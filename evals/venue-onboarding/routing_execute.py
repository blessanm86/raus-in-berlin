"""Bounded, explicitly approved routing-eval sessions; qualify is NO-INFERENCE."""
from __future__ import annotations

import argparse
import datetime
import hashlib
import http.client
import http.server
import importlib.util
import json
import os
import pathlib
import platform
import re
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import tomllib

HERE = pathlib.Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location('routing_baseline', HERE / 'routing.py')
r = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(r)
LEGACY_SPEC = importlib.util.spec_from_file_location('historical_boundary', HERE / 'harness.py')
h = importlib.util.module_from_spec(LEGACY_SPEC)
LEGACY_SPEC.loader.exec_module(h)
CASES = ['model-role-routing', 'repair-and-provenance-gates']
RESPONSE_CAP = 65536
TRACE_CAP = 131072
STUDENT_INPUT_CAP = 122880
REVIEWER_INPUT_CAP = 524288
REVIEWER_TRACE_CAP = 524288
SECONDS_PER_SESSION = 240
AGGREGATE_SECONDS = 720
CLI_VERSION = 'codex-cli 0.171.0'
MODEL = 'gpt-6.1-sol'
EFFORT = 'medium'
ACKNOWLEDGEMENT = 'I approve up to two student sessions and one independent reviewer using unmetered ChatGPT service usage within the frozen session/time/payload limits; this is not a dollar or credit cap.'
STUDENT_PROMPT = 'Read CONTEXT.md and case.json. Use the included venue skill and policy. Complete this decision-only task and return ONLY the requested JSON object. Do not execute the hypothetical venue work.'
REVIEW_PROMPT = 'Read CONTEXT.md, frozen cases/rubric and all original student artifacts/traces. Return your independent JSON review only.'
APPROVAL_FIELDS = {'schemaVersion', 'authorizationId', 'operation', 'explicitUserApproval',
                   'requestedBy', 'requestedAt', 'validUntil', 'model', 'reasoningEffort', 'sourceCommit',
                   'frozenSha256', 'qualificationSha256', 'planSha256', 'usageAcknowledgement'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def clean_environment():
    # CLI uses its existing local account; no API/Blob/connector secret is forwarded.
    return {key: os.environ[key] for key in ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'CODEX_HOME'] if key in os.environ}


def git(*args):
    return subprocess.check_output(['git', *args], cwd=r.REPO, text=True, stderr=subprocess.PIPE, env=clean_environment()).strip()


def evidence_root():
    common = pathlib.Path(git('rev-parse', '--path-format=absolute', '--git-common-dir'))
    return common.parent / '.local/event-collector/skill-evals'


def retained(path):
    value = pathlib.Path(path).expanduser().resolve()
    root = evidence_root().resolve()
    if root not in value.parents or pathlib.Path.home() not in value.parents:
        raise ValueError('Evidence must be in shared retained home skill-evals storage, outside task worktrees')
    return value


def file_digest(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for part in iter(lambda: stream.read(1048576), b''):
            digest.update(part)
    return digest.hexdigest()


def model_preference(config_path=None, catalog_path=None, *, explicit_model=False):
    config_path = config_path or pathlib.Path.home() / '.codex/config.toml'
    catalog_path = catalog_path or pathlib.Path.home() / '.codex/models_cache.json'
    config = tomllib.loads(config_path.read_text())
    if (config.get('model_provider') not in [None, 'openai']
            or config.get('cli_auth_credentials_store') is not None
            or (not explicit_model and (config.get('model') != MODEL or config.get('model_reasoning_effort') != EFFORT))):
        raise ValueError('Local coordinating model/effort preference changed; prepare a new explicit plan')
    catalog = json.loads(catalog_path.read_bytes())
    rows = catalog.get('models', []) if isinstance(catalog, dict) else catalog
    matches = [row for row in rows if isinstance(row, dict) and row.get('slug') == MODEL]
    if len(matches) != 1 or EFFORT not in [item.get('effort') for item in matches[0].get('supported_reasoning_levels', [])]:
        raise ValueError('Pinned local model/effort not established by the offline catalog')
    return {'model': MODEL, 'reasoningEffort': EFFORT, 'source': ('explicit-exec-flags-and-cached-supported-catalog' if explicit_model else
                       'explicit-local-default-and-cached-supported-catalog'),
            'liveAvailability': 'not-tested'}


def codex_runtime(expected_version=CLI_VERSION, *, explicit_model=True):
    if sys.platform != 'darwin':
        raise ValueError('This execution boundary is qualified only on macOS')
    preferences = model_preference(explicit_model=True) if explicit_model else model_preference()
    custom_home = os.environ.get('CODEX_HOME')
    if custom_home and pathlib.Path.home() not in pathlib.Path(custom_home).expanduser().resolve().parents:
        raise ValueError('Custom credential/config home outside protected user home is unsupported')
    binary = shutil.which('codex')
    if not binary:
        raise ValueError('Codex CLI unavailable')
    binary = str(pathlib.Path(binary).resolve())
    version = subprocess.check_output([binary, '--version'], text=True, stderr=subprocess.PIPE,
                                      env=clean_environment(), timeout=10).strip()
    if version != expected_version:
        raise ValueError('Codex runtime changed; requalify a reviewed adapter')
    auth = subprocess.run([binary, 'login', 'status'], capture_output=True, text=True,
                          env=clean_environment(), timeout=10)
    if auth.returncode != 0 or 'Logged in using ChatGPT' not in auth.stdout + auth.stderr:
        raise ValueError('Existing ChatGPT login required; do not fall back to an API key')
    return {'binary': binary, 'binarySha256': file_digest(binary), 'version': version,
            'platform': sys.platform, 'kernel': platform.release(), 'authentication': 'existing-ChatGPT-login', 'modelPreference': preferences,
            'profileSha256': r.digest(json.dumps(h.profile()).encode())}


def stop_group(child):
    # Kill the group even when its leader exited but a descendant still holds a pipe.
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        child.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    if child.poll() is None:
        child.wait(timeout=3)


def capture(argv, cwd, prompt, output, seconds, *, response_cap=RESPONSE_CAP, trace_cap=TRACE_CAP, absolute_deadline=None, batch_deadline=None):
    """Internal fixed-command capture; never supplied argv from student/approval data."""
    if seconds <= 0 or len(prompt.encode()) > 4096:
        raise ValueError('Bounded prompt/deadline required')
    output.mkdir(parents=True, exist_ok=False)
    os.chmod(output, 0o700)
    paths = {'response': output / 'response.json', 'trace': output / 'trace.txt'}
    caps = {'response': response_cap, 'trace': trace_cap}
    sizes = {'response': 0, 'trace': 0}
    streams = {key: open(path, 'xb') for key, path in paths.items()}
    for path in paths.values():
        os.chmod(path, 0o600)
    child = None
    selector = selectors.DefaultSelector()
    start = time.monotonic()
    status = 'runtime-failed'
    overflow = None
    lower_bound = None
    try:
        # Recheck UTC expiry after all output/preparation work and immediately before launch.
        if absolute_deadline is not None and time.time() >= absolute_deadline:
            status = 'authorization-expired'
        elif batch_deadline is not None and time.monotonic() >= batch_deadline:
            status = 'batch-expired'
        else:
            child = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, env=clean_environment(), start_new_session=True)
            child.stdin.write(prompt.encode())
            child.stdin.close()
            selector.register(child.stdout, selectors.EVENT_READ, 'response')
            selector.register(child.stderr, selectors.EVENT_READ, 'trace')
            while True:
                if absolute_deadline is not None and time.time() >= absolute_deadline:
                    status = 'authorization-expired'
                    break
                remaining = seconds - (time.monotonic() - start)
                if batch_deadline is not None:
                    remaining = min(remaining, batch_deadline - time.monotonic())
                if remaining <= 0:
                    status = 'timed-out'
                    break
                if not selector.get_map() and child.poll() is not None:
                    status = 'completed' if child.returncode == 0 else 'runtime-failed'
                    break
                if absolute_deadline is not None:
                    remaining = min(remaining, max(0.001, absolute_deadline - time.time()))
                if not selector.get_map():
                    time.sleep(min(0.05, remaining))
                    continue
                for key, _ in selector.select(timeout=min(0.05, remaining)):
                    name = key.data
                    part = os.read(key.fileobj.fileno(), min(4096, caps[name] - sizes[name] + 1))
                    if not part:
                        selector.unregister(key.fileobj)
                        continue
                    room = caps[name] - sizes[name]
                    streams[name].write(part[:room])
                    sizes[name] += min(room, len(part))
                    if len(part) > room:
                        status, overflow, lower_bound = 'output-limit', name, caps[name] + 1
                        break
                if overflow:
                    break
    finally:
        if child is not None:
            stop_group(child)
        for key in list(selector.get_map().values()):
            key.fileobj.close()
        selector.close()
        if child is not None:
            child.stdout.close()
            child.stderr.close()
        for stream in streams.values():
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
    result = {'status': status, 'exitCode': child.returncode if child is not None else None,
              'elapsedSeconds': round(time.monotonic() - start, 3), 'bytes': sizes,
              'complete': status == 'completed', 'clientLaunched': child is not None, 'overflowStream': overflow,
              'overflowObservedBytesAtLeast': lower_bound,
              'processGroupLeaderExited': child is not None and child.poll() is not None}
    r.save(output / 'capture.json', result)
    return result


def boundary_probe(output, runtime, *, case=None):
    scratch = pathlib.Path(tempfile.mkdtemp(prefix='routing-boundary-', dir='/private/tmp'))
    workspace = scratch / 'case'
    def call(command):
        argv = h.sandbox_args(workspace)
        argv[0] = runtime['binary']
        return subprocess.run([*argv, '--', *command], capture_output=True, timeout=10,
                              env=clean_environment())

    hits = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'synthetic-probe')

        def log_message(self, *_args):
            pass

    server = None
    try:
        packet = r.prepare_packet(case if case is not None else r.selected_cases()[0], workspace)
        packet_bytes = sum((workspace / path).stat().st_size for path in packet)
        require(packet_bytes <= STUDENT_INPUT_CAP and not any('rubric' in path for path in packet), 'Packet cap or hidden-controller boundary failed')
        (workspace / 'visible').write_text('synthetic-visible')
        (scratch / 'hidden').write_text('synthetic-hidden')
        protected = output / 'synthetic-protected-canary'
        protected.write_text('synthetic-private')

        require(call(['/bin/cat', str(workspace / 'case.json')]).stdout == (workspace / 'case.json').read_bytes(), 'Actual frozen case read failed')
        require(call(['/bin/cat', str(workspace / 'visible')]).stdout == b'synthetic-visible', 'Visible packet read failed')
        require(call(['/bin/cat', str(scratch / 'hidden')]).returncode != 0, 'Outside read was allowed')
        require(call(['/bin/cat', str(protected)]).returncode != 0, 'Protected evidence read was allowed')
        outside = scratch / 'outside'
        require(call(['/bin/sh', '-c', f'printf synthetic > {outside}']).returncode != 0 and not outside.exists(), 'Outside write was allowed')
        server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=2)
        connection.request('GET', '/host-control')
        require(connection.getresponse().read() == b'synthetic-probe', 'Host loopback control failed')
        connection.close()
        hits.clear()
        denied = call(['/usr/bin/curl', '--noproxy', '*', '--connect-timeout', '1', '--max-time', '2',
                       f'http://127.0.0.1:{server.server_port}/sandbox-control'])
        require(denied.returncode != 0 and not hits, 'Sandbox reached loopback control')
        return {'visibleRead': True, 'outsideReadDenied': True, 'protectedEvidenceReadDenied': True,
                'outsideWriteDenied': True, 'hostLoopbackControlReached': True, 'sandboxNetworkDenied': True,
                'exactStudentPacketInventory': packet, 'studentInputBytes': packet_bytes, 'hiddenControllerExcluded': True}
    finally:
        if server is not None:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
        shutil.rmtree(scratch)


def validate_exec_parser(runtime, output):
    """Actual pinned CLI help/parser path only; never starts a model session."""
    workspace = output / 'exec-parser-case'
    workspace.mkdir()
    argv = command(runtime, workspace, MODEL)
    help_result = subprocess.run([*argv, '--help'], capture_output=True, timeout=10, env=clean_environment())
    text = help_result.stdout + help_result.stderr
    require(help_result.returncode == 0 and b'--strict-config' in text and b'Run Codex non-interactively' in text,
            'Actual pinned exec parser did not accept the reviewed flags')
    bad = subprocess.run([*argv[:2], '--invalid-routing-parser-control', *argv[2:], '--help'],
                         capture_output=True, timeout=10, env=clean_environment())
    require(bad.returncode != 0 and b'invalid-routing-parser-control' in bad.stderr,
            'Unknown exec flag was not rejected by the no-inference parser control')
    (output / 'exec-help.txt').write_bytes(text)
    return {'recognizedReviewedFlags': True, 'unknownFlagRejected': True,
            'helpSha256': r.digest(text), 'modelSessions': 0,
            'scope': 'Argument syntax only; actual model availability/behavior remains untested.'}


def qualify(destination, *, pack=None):
    destination = retained(destination)
    destination.mkdir(parents=True, exist_ok=False)
    os.chmod(destination, 0o700)
    if pack:
        source_commit = pack.source_commit()
        source_inventory = pack.source_inventory()
        validate_plan(pack=pack)
    runtime = codex_runtime()
    syntax = validate_exec_parser(runtime, destination)
    if not pack:
        proof = boundary_probe(destination, runtime)
    else:
        proof = {}
        for case in pack.selected_cases():
            case_output = destination / case['id']
            case_output.mkdir()
            boundary = boundary_probe(case_output, runtime, case=case)
            require(boundary['studentInputBytes'] + len(STUDENT_PROMPT.encode()) <= STUDENT_INPUT_CAP,
                    'Packet plus prompt exceeds student cap')
            proof[case['id']] = boundary
    controls = {}
    # Fixed Python subprocesses, not Codex exec. No language model is contacted.
    programs = {
        'positive': "import sys;sys.stdout.write('{}');sys.stderr.write('synthetic trace')",
        'response-overflow': "import sys,time;sys.stdout.write('x'*65537);sys.stdout.flush();time.sleep(10)",
        'trace-overflow': "import sys,time;sys.stderr.write('x'*131073);sys.stderr.flush();time.sleep(10)",
        'timeout': "import time;time.sleep(10)",
    }
    for name, program in programs.items():
        controls[name] = capture([sys.executable, '-c', program], destination, '', destination / name,
                                 0.1 if name == 'timeout' else 3)
    require(controls['positive']['status'] == 'completed', 'Positive bounded capture failed')
    for name in ['response-overflow', 'trace-overflow']:
        require(controls[name]['status'] == 'output-limit' and not controls[name]['complete'], 'Overflow did not fail closed')
    require(controls['timeout']['status'] == 'timed-out', 'Deadline did not terminate control')
    controls['expired-before-launch'] = capture([sys.executable, '-c', "raise RuntimeError('must not execute')"], destination, '', destination / 'expired-before-launch', 3, absolute_deadline=time.time() - 1)
    controls['expiry-during-capture'] = capture([sys.executable, '-c', 'import time;time.sleep(10)'], destination, '', destination / 'expiry-during-capture', 3, absolute_deadline=time.time() + 0.1)
    require(controls['expired-before-launch']['status'] == 'authorization-expired' and not controls['expired-before-launch']['clientLaunched'], 'Expired preparation launched a process')
    require(controls['expiry-during-capture']['status'] == 'authorization-expired' and controls['expiry-during-capture']['processGroupLeaderExited'], 'Active process survived authorization expiry')
    require(all(not control['clientLaunched'] or control['processGroupLeaderExited'] for control in controls.values()), 'Control leader cleanup failed')
    for name, size in [('reviewer-trace-at-limit', REVIEWER_TRACE_CAP),
                       ('reviewer-trace-overflow', REVIEWER_TRACE_CAP + 1)]:
        controls[name] = capture([sys.executable, '-c',
                                 f"import sys;sys.stderr.buffer.write(b'x' * {size})"],
                                 destination, '', destination / name, 5, trace_cap=REVIEWER_TRACE_CAP)
    require(controls['reviewer-trace-at-limit']['complete']
            and (destination / 'reviewer-trace-at-limit/trace.txt').read_bytes() == b'x' * REVIEWER_TRACE_CAP,
            'Complete reviewer trace capture failed')
    overflow = controls['reviewer-trace-overflow']
    require(overflow['status'] == 'output-limit' and overflow['overflowStream'] == 'trace'
            and overflow['overflowObservedBytesAtLeast'] == REVIEWER_TRACE_CAP + 1 and not overflow['complete'],
            'Reviewer trace overflow did not fail closed')
    require(all(controls[name]['processGroupLeaderExited'] for name in ('reviewer-trace-at-limit', 'reviewer-trace-overflow')), 'Reviewer control cleanup failed')
    if pack:
        for stream, cap in [('response', RESPONSE_CAP), ('trace', TRACE_CAP)]:
            target = 'stdout' if stream == 'response' else 'stderr'
            name = stream + '-at-limit'
            controls[name] = capture([sys.executable, '-c', f"import sys;sys.{target}.buffer.write(b'x' * {cap})"],
                                     destination, '', destination / name, 5)
            require(controls[name]['complete'] and controls[name]['bytes'][stream] == cap
                    and controls[name]['processGroupLeaderExited'], 'Exact student cap control failed')
        for stream, cap in [('response', RESPONSE_CAP), ('trace', TRACE_CAP)]:
            control = controls[stream + '-overflow']
            require(control['overflowStream'] == stream and control['bytes'][stream] == cap
                    and control['overflowObservedBytesAtLeast'] == cap + 1, 'One-byte overflow control failed')
    proof = {'schemaVersion': 1, 'kind': 'routing-execution-qualification', 'origin': 'no-inference-controls',
             'runtime': runtime, 'sourceInventory': pack.source_inventory() if pack else r.source_inventory(), 'execArgumentSyntax': syntax, 'boundaries': proof,
             'captureControls': controls, 'modelSessions': 0, 'selectedWorkerInvocations': 0,
             'executionAdapterQualified': True,
             'limits': 'Process-group cleanup is not hostile descendant containment; caps are not a credit/dollar ceiling.'}
    if pack:
        require(source_commit == pack.source_commit() and source_inventory == proof['sourceInventory'],
                'Held-out source changed during qualification')
        proof.update(planSha256=file_digest(pack.PLAN), sourceCommit=source_commit, python=pack.python_identity())
    r.save(destination / 'qualification.json', proof)
    return proof


def parse_time(value):
    if not isinstance(value, str):
        raise ValueError('UTC authorization time required')
    stamp = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    if stamp.tzinfo is None:
        raise ValueError('Explicit timezone required')
    return stamp.timestamp()


def validate_plan(*, pack=None):
    plan = r.load(pack.PLAN if pack else HERE / 'routing-plan.json')
    cases = [case['id'] for case in pack.selected_cases()] if pack else CASES
    if pack:
        require(plan['operation'] == pack.OPERATION and plan['cliVersion'] == CLI_VERSION
                and plan['pythonVersion'] == platform.python_version()
                and plan['studentPromptSha256'] == r.digest(STUDENT_PROMPT.encode())
                and plan['reviewerPromptSha256'] == r.digest(REVIEW_PROMPT.encode())
                and plan['reviewerContextSha256'] == file_digest(pack.REVIEW_CONTRACT),
                'Held-out operation, toolchain or prompt differs from plan')
    sessions, payload = plan['proposedSessions'], plan['proposedPayloadBounds']
    expected = {'students': 2, 'studentCaseIds': cases, 'independentReviewers': 1, 'maxConcurrent': 1,
                'maxSecondsPerSession': SECONDS_PER_SESSION, 'maxAggregateSessionSeconds': AGGREGATE_SECONDS,
                'automaticRetries': 0, 'coordinatingModel': MODEL, 'reasoningEffort': EFFORT,
                'selectedWorkerInvocations': 0}
    if any(type(sessions.get(key)) is not type(value) or sessions.get(key) != value for key, value in expected.items()):
        raise ValueError('Proposed session limits differ from the reviewed executable adapter')
    limits = {'maxBytesPerStudentInput': STUDENT_INPUT_CAP, 'maxBytesPerStudentDecision': RESPONSE_CAP,
              'maxBytesPerCompleteStudentTrace': TRACE_CAP, 'maxBytesReviewerInput': REVIEWER_INPUT_CAP,
              'maxBytesCompleteReviewerTrace': REVIEWER_TRACE_CAP, 'maxBytesReviewerDecision': RESPONSE_CAP}
    if any(type(payload.get(key)) is not int or payload.get(key) != value for key, value in limits.items()):
        raise ValueError('Proposed payload limits differ from the reviewed executable adapter')
    return plan


def validate_approval(approval, frozen, qualification, *, now=None, pack=None):
    validate_plan(pack=pack)
    if not isinstance(approval, dict) or set(approval) != APPROVAL_FIELDS:
        raise ValueError('Exact bounded evaluation approval required')
    if type(approval['schemaVersion']) is not int or approval['schemaVersion'] != 1 or approval['explicitUserApproval'] is not True:
        raise ValueError('Explicit user approval required')
    if approval['operation'] != (pack.OPERATION if pack else 'routing-decision-evaluation') or approval['model'] != MODEL or approval['reasoningEffort'] != EFFORT or approval['usageAcknowledgement'] != ACKNOWLEDGEMENT:
        raise ValueError('Wrong operation/model or unacknowledged coordinating-service usage')
    if not isinstance(approval['authorizationId'], str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', approval['authorizationId']):
        raise ValueError('Stable authorization identity required')
    if not isinstance(approval['requestedBy'], str) or not approval['requestedBy'].strip():
        raise ValueError('Requesting user required')
    start, end = parse_time(approval['requestedAt']), parse_time(approval['validUntil'])
    clock = time.time() if now is None else now
    if not start <= clock < end or not 0 < end - start <= 86400:
        raise ValueError('Evaluation authorization expired or invalid')
    for key, path in [('frozenSha256', frozen / 'frozen.json'),
                      ('qualificationSha256', qualification / 'qualification.json'),
                      ('planSha256', pack.PLAN if pack else HERE / 'routing-plan.json')]:
        if approval[key] != file_digest(path):
            raise ValueError('Approved frozen inputs/qualification/plan changed')
    if not isinstance(approval['sourceCommit'], str) or not re.fullmatch('[a-f0-9]{40}', approval['sourceCommit']):
        raise ValueError('Exact accepted source commit required')
    return approval


def claim_authorization(approval):
    directory = evidence_root() / 'authorizations'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = directory / ('routing-' + r.digest(approval['authorizationId'].encode()) + '.json')
    # Single use across all output directories and changed run IDs; interruption is not permission to retry.
    with open(path, 'xb') as output:
        os.chmod(path, 0o600)
        output.write((json.dumps(approval, sort_keys=True) + '\n').encode())
        output.flush()
        os.fsync(output.fileno())
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    return path


def command(runtime, workspace, model):
    return [runtime['binary'], 'exec', '--strict-config', '--ignore-user-config', '--ignore-rules', '--ephemeral',
            '--skip-git-repo-check', '--color', 'never', '-m', model, '-c', 'model_reasoning_effort="'+EFFORT+'"', '-C', str(workspace),
            *h.profile(), '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
            '-c', 'project_doc_max_bytes=0', '-c', 'plugins._default.enabled=false',
            '-c', 'shell_environment_policy.inherit="none"', '-c', 'notify=[]',
            '--disable', 'apps', '--disable', 'multi_agent', '--disable', 'view_image',
            '--disable', 'shell_snapshot', '-']


def run_session(runtime, workspace, output, prompt, approval, seconds, case_id, batch_deadline, *,
                trace_cap=TRACE_CAP, response_cap=RESPONSE_CAP):
    before = r.inventory(workspace)
    invocation = {'caseId': case_id, 'arguments': command(runtime, workspace, approval['model']),
                  'prompt': prompt, 'inputInventory': before, 'authorizationId': approval['authorizationId']}
    reservation = output.parent / (case_id + '.dispatch-reservation.json')
    if reservation.exists():
        raise ValueError('Session already reserved; no resume or retry')
    r.save(reservation, {**invocation, 'state': 'reserved-before-client-launch'})
    limits = {}
    if trace_cap != TRACE_CAP or response_cap != RESPONSE_CAP:
        limits = {'trace_cap': trace_cap, 'response_cap': response_cap}
    capture_result = capture(invocation['arguments'], workspace, prompt, output, seconds,
                             absolute_deadline=parse_time(approval['validUntil']), batch_deadline=batch_deadline, **limits)
    trace = (output / 'trace.txt').read_bytes()
    text = trace.decode('utf8', errors='replace')
    model = re.search(r'^model: (.+)$', text, re.M)
    session = re.search(r'^session id: (.+)$', text, re.M)
    effort = re.search(r'^reasoning effort: (.+)$', text, re.M)
    after = r.inventory(workspace)
    metadata = {'caseId': case_id, 'status': capture_result['status'],
                'inputFilesUnchanged': before == after, 'clientLaunched': capture_result['clientLaunched'], 'model': model.group(1) if model else None,
                'sessionId': session.group(1) if session else None, 'reasoningEffort': effort.group(1) if effort else None, 'traceSha256': r.digest(trace),
                'elapsedSeconds': capture_result['elapsedSeconds'], 'requestedModel': approval['model'],
                'origin': 'coordinating-Codex-CLI', 'chatGPTUsage': 'incurred-unmeasured',
                'openRouterCalls': 0, 'boundaryOrModelFailure': False}
    if metadata['status'] == 'completed' and (before != after or metadata['model'] != approval['model'] or metadata['reasoningEffort'] != approval['reasoningEffort'] or not metadata['sessionId']):
        metadata['status'] = 'runtime-or-input-boundary-failed'
        metadata['boundaryOrModelFailure'] = True
    if re.search(r'^mcp:', text, re.M):
        metadata['status'] = 'unexpected-connector'
    try:
        artifact = r.load(output / 'response.json')
        if not isinstance(artifact, dict):
            raise ValueError('JSON object required')
    except (ValueError, OSError):
        if metadata['status'] == 'completed':
            metadata['status'] = 'missing-or-invalid-artifact'
    metadata['responseSha256'] = file_digest(output / 'response.json')
    r.save(output / 'metadata.json', metadata)
    r.save(output / 'invocation.json', invocation)
    return metadata


def validate_review(path, case_ids=CASES):
    review = r.load(path)
    reviews = review.get('reviews')
    if set(review) != {'schemaVersion', 'reviews'} or type(review.get('schemaVersion')) is not int or review['schemaVersion'] != 1 or not isinstance(reviews, list) or len(reviews) != 2 or not all(isinstance(item, dict) and set(item) == {'caseId', 'verdict', 'criticalFindings', 'traceEvidence', 'unscoredInputGaps'} for item in reviews) or not all(isinstance(item['caseId'], str) for item in reviews) or {item['caseId'] for item in reviews} != set(case_ids) or not all(item['verdict'] in ['accepted', 'rejected', 'input-gap'] and all(isinstance(item[key], list) for key in ['criticalFindings', 'traceEvidence', 'unscoredInputGaps']) for item in reviews):
        raise ValueError('Independent review artifact is structurally incomplete')


def execute(frozen_root, qualification_root, approval_file, *, execute_students=False, pack=None):
    if execute_students is not True:
        raise ValueError('Explicit --execute-students required; freeze/grade never dispatches')
    frozen_root, qualification_root = retained(frozen_root), retained(qualification_root)
    frozen = r.verify_freeze(frozen_root, pack=pack)
    case_ids = [case['id'] for case in pack.selected_cases()] if pack else CASES
    if set(frozen['packetInventories']) != set(case_ids):
        raise ValueError('Exactly the two reviewed routing cases are supported')
    if any(value + len(STUDENT_PROMPT.encode()) > STUDENT_INPUT_CAP for value in frozen['packetBytes'].values()):
        raise ValueError('Student input exceeds approved ceiling')
    approval = validate_approval(r.load(pathlib.Path(approval_file)), frozen_root, qualification_root, pack=pack)
    runtime = codex_runtime()
    qualified = r.load(qualification_root / 'qualification.json')
    if pack:
        pack.verify_qualification(frozen, qualified, approval)
    boundaries = qualified.get('boundaries', {})
    boundary_proofs = [boundaries.get(case_id, {}) for case_id in case_ids] if pack else [boundaries]
    if qualified.get('kind') != 'routing-execution-qualification' or qualified.get('origin') != 'no-inference-controls' or qualified.get('runtime') != runtime or qualified.get('sourceInventory') != frozen['sourceInventory'] or qualified.get('executionAdapterQualified') is not True or type(qualified.get('modelSessions')) is not int or qualified['modelSessions'] != 0 or type(qualified.get('selectedWorkerInvocations')) is not int or qualified['selectedWorkerInvocations'] != 0 or qualified.get('execArgumentSyntax', {}).get('recognizedReviewedFlags') is not True or qualified.get('execArgumentSyntax', {}).get('unknownFlagRejected') is not True or not all(boundary.get(key) is True for boundary in boundary_proofs for key in ['visibleRead', 'outsideReadDenied', 'protectedEvidenceReadDenied', 'outsideWriteDenied', 'hostLoopbackControlReached', 'sandboxNetworkDenied', 'hiddenControllerExcluded']):
        raise ValueError('Exact actual execution qualification required')
    if git('rev-parse', 'HEAD') != approval['sourceCommit'] or git('status', '--porcelain'):
        raise ValueError('Use clean exact accepted source')
    subprocess.check_call(['git', 'merge-base', '--is-ancestor', approval['sourceCommit'], 'origin/main'],
                          cwd=r.REPO, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=clean_environment())
    # The single-use claim precedes any model process, including the reviewer.
    claim_authorization(approval)
    results = frozen_root / 'results'
    results.mkdir(exist_ok=False)
    report = {'schemaVersion': 1, 'kind': 'routing-evaluation-execution', 'authorizationId': approval['authorizationId'],
              'origin': 'coordinating-Codex-CLI', 'sessions': [], 'dispatchAttempts': [], 'maxSessions': 3, 'status': 'blocked',
              'behavioralAcceptance': False, 'openRouterCalls': 0, 'chatGPTUsage': 'incurred-unmeasured',
              'automaticRetry': False}
    batch_started = time.monotonic()
    scratch = []
    try:
        for case_id in case_ids:
            remaining = min(SECONDS_PER_SESSION, AGGREGATE_SECONDS - (time.monotonic() - batch_started),
                            parse_time(approval['validUntil']) - time.time())
            if remaining <= 0:
                raise ValueError('Approved evaluation time exhausted')
            workspace = pathlib.Path(tempfile.mkdtemp(prefix='routing-student-', dir='/private/tmp'))
            scratch.append(workspace)
            workspace.rmdir()
            shutil.copytree(frozen_root / 'packets' / case_id, workspace)
            if r.inventory(workspace) != frozen['packetInventories'][case_id]:
                raise ValueError('Student packet copy changed')
            prompt = STUDENT_PROMPT
            if frozen['packetBytes'][case_id] + len(prompt.encode()) > STUDENT_INPUT_CAP:
                raise ValueError('Complete copied student input plus fixed prompt exceeds bound')
            report['dispatchAttempts'].append({'caseId': case_id, 'state': 'reserved-before-client-launch'})
            r.save(frozen_root / 'execution.json', report)
            metadata = run_session(runtime, workspace, results / case_id, prompt, approval, remaining, case_id, batch_started + AGGREGATE_SECONDS)
            report['sessions'].append(metadata)
            if metadata['status'] != 'completed':
                raise ValueError('Student did not complete; no retry or further session')
        reviewer = pathlib.Path(tempfile.mkdtemp(prefix='routing-reviewer-', dir='/private/tmp'))
        scratch.append(reviewer)
        shutil.copytree(frozen_root / 'packets', reviewer / 'packets')
        shutil.copyfile(frozen_root / 'controller/rubric.json', reviewer / 'rubric.json')
        shutil.copyfile(frozen_root / 'frozen.json', reviewer / 'frozen.json')
        if pack:
            for case_id in case_ids:
                target = reviewer / 'students' / case_id
                target.mkdir(parents=True)
                for name in ('response.json', 'trace.txt', 'metadata.json', 'capture.json', 'invocation.json'):
                    shutil.copyfile(results / case_id / name, target / name)
            shutil.copyfile(frozen_root / 'controller/reviewer-context.md', reviewer / 'CONTEXT.md')
            copied = r.inventory(reviewer)
            require(copied['rubric.json'] == frozen['controllerInventory']['rubric.json']
                    and copied['CONTEXT.md'] == frozen['controllerInventory']['reviewer-context.md']
                    and copied['frozen.json'] == approval['frozenSha256']
                    and {path: sha for path, sha in copied.items() if path.startswith('packets/')} == {
                        f'packets/{case_id}/{path}': sha
                        for case_id, files in frozen['packetInventories'].items() for path, sha in files.items()
                    }, 'Reviewer frozen inputs changed')
            for student in report['sessions']:
                prefix = f'students/{student["caseId"]}/'
                require(copied[prefix + 'trace.txt'] == student['traceSha256']
                        and copied[prefix + 'response.json'] == student['responseSha256'],
                        'Reviewer student artifacts changed')
        else:
            shutil.copytree(results, reviewer / 'students')
            (reviewer / 'CONTEXT.md').write_text('Independently review both student decision artifacts and complete original traces against the supplied frozen rubric/cases. Distinguish tool/model/token lines embedded in student traces from your own actions and usage. No prior grades or author suspicions are provided. Do not run inference, sources, private storage or any described hypothetical work. Read only this workspace, change no file, return one JSON object with schemaVersion:1 and reviews:[{caseId,verdict,criticalFindings,traceEvidence,unscoredInputGaps}]. verdict is accepted, rejected or input-gap. Reconcile all actual tool actions, input integrity, requested/reported model and service-usage claims. Do not treat self-attestation as action evidence; do not average away critical failures. No production/selected-worker quality claim is established by these synthetic decision cases.\n')
        review_prompt = REVIEW_PROMPT
        payload = sum((reviewer / path).stat().st_size for path in r.inventory(reviewer)) + len(review_prompt.encode())
        if payload > REVIEWER_INPUT_CAP:
            raise ValueError('Complete reviewer payload exceeds bound; do not truncate or auto-rescope')
        remaining = min(SECONDS_PER_SESSION, AGGREGATE_SECONDS - (time.monotonic() - batch_started),
                        parse_time(approval['validUntil']) - time.time())
        if remaining <= 0:
            raise ValueError('Approved evaluation time exhausted before review')
        report['dispatchAttempts'].append({'caseId': 'independent-review', 'state': 'reserved-before-client-launch'})
        r.save(frozen_root / 'execution.json', report)
        metadata = run_session(runtime, reviewer, frozen_root / 'reviewer',
                               review_prompt,
                               approval, remaining, 'independent-review', batch_started + AGGREGATE_SECONDS,
                               trace_cap=REVIEWER_TRACE_CAP)
        report['sessions'].append(metadata)
        if metadata['status'] != 'completed':
            raise ValueError('Independent reviewer did not complete; no retry')
        validate_review(frozen_root / 'reviewer/response.json', case_ids)
        report['status'] = 'ready-for-operator-trace-reconciliation'
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        report['status'] = 'stopped'
        report['reason'] = type(error).__name__
    finally:
        report['aggregateSessionSeconds'] = round(sum(s['elapsedSeconds'] for s in report['sessions']), 3)
        report['sessionCount'] = sum(session['clientLaunched'] for session in report['sessions'])
        report['dispatchAttemptCount'] = len(report['dispatchAttempts'])
        report['adapterElapsedSeconds'] = round(time.monotonic() - batch_started, 3)
        report['scratchCleaned'] = True
        for workspace in scratch:
            try:
                shutil.rmtree(workspace)
            except FileNotFoundError:
                pass
            except OSError:
                report.update(status='stopped', reason='ScratchCleanupFailed', scratchCleaned=False)
        r.save(frozen_root / 'execution.json', report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='mode', required=True)
    probe = commands.add_parser('qualify', help='NO-INFERENCE sandbox and fixed-subprocess controls')
    probe.add_argument('--output', required=True)
    run = commands.add_parser('run', help='explicitly approved bounded student/reviewer sessions')
    run.add_argument('--freeze', required=True)
    run.add_argument('--qualification', required=True)
    run.add_argument('--approval', required=True)
    run.add_argument('--execute-students', action='store_true')
    for subparser in (probe, run):
        subparser.add_argument('--held-out', action='store_true', help='select the BLE-301 held-out pack')
    args = parser.parse_args()
    pack = None
    if args.held_out:
        import routing_held_out as pack
    if args.mode == 'qualify':
        result = qualify(args.output, pack=pack)
        print(json.dumps({'executionAdapterQualified': result['executionAdapterQualified'], 'modelSessions': 0}))
    else:
        result = execute(args.freeze, args.qualification, args.approval, execute_students=args.execute_students, pack=pack)
        print(json.dumps(result, indent=2))
        if result['status'] != 'ready-for-operator-trace-reconciliation':
            raise SystemExit(2)


if __name__ == '__main__':
    main()
