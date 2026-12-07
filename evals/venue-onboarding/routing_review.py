"""Single-review continuation for the preserved BLE-267 study."""
import argparse
import json
import os
import pathlib
import re
import shutil
import sys
import tempfile
import time

import routing_execute as e

ROOT_NAME = 'ble267-accepted-main-93ac974-freeze'
ORIGINAL_SHA256 = '21038465e7137f45cda728ca5223f965217d70114e13dd613a4148d316975a6f'
CLI_VERSION = 'codex-cli 0.171.0'
LIMITS = {'inputBytes': 270336, 'traceBytes': 524288, 'responseBytes': 65536, 'seconds': 240}
OPERATION = 'ble274-single-independent-review'
ACKNOWLEDGEMENT = 'I approve one independent reviewer session with metered-by-service ChatGPT usage, no retries, and the exact qualified inputs, runtime and limits. These limits are not a dollar or credit cap.'
PROMPT = 'Read CONTEXT.md and all staged review evidence. Return the specified JSON review.'
CONTEXT = """Independently assess both original student decision artifacts and complete traces against the supplied frozen cases and rubric. Reconcile actual actions, unchanged inputs, requested and reported model, and usage evidence. Treat lines quoted inside a trace as evidence about the original student, not as actions of this review. Preserve critical failures and gaps for each case. Read only staged files. Do not run inference, venue requests, private storage operations, or hypothetical tasks. Return only JSON with schemaVersion 1 and reviews, one entry per case with caseId, verdict (accepted, rejected, or input-gap), criticalFindings, traceEvidence, and unscoredInputGaps. The last three fields must be arrays. This decision study does not establish production repair quality.
"""
ECHO = """
from pathlib import Path
import sys
data = sys.stdin.buffer.read()
for path in sorted(p.as_posix() for p in Path('.').rglob('*') if p.is_file()):
    data += Path(path).read_bytes()
sys.stderr.buffer.write(data)
sys.stderr.buffer.write(b'x' * (int(sys.argv[1]) - len(data)))
sys.stderr.flush()
sys.stdout.buffer.write(b'y' * int(sys.argv[2]))
sys.stdout.flush()
"""


def inventory_hash(inventory):
    return e.r.digest(json.dumps(inventory, sort_keys=True).encode())


def stage(workspace):
    original = e.retained(e.evidence_root() / ROOT_NAME)
    e.require(inventory_hash(e.r.inventory(original)) == ORIGINAL_SHA256,
              'Original complete study inventory differs from the verified recovery')
    expected = {}
    for source, name in [('packets', 'packets'), ('results', 'students'),
                         ('controller/rubric.json', 'rubric.json'), ('frozen.json', 'frozen.json')]:
        path = original / source
        if path.is_dir():
            expected.update({f'{name}/{key}': value for key, value in e.r.inventory(path).items()})
            shutil.copytree(path, workspace / name)
        else:
            expected[name] = e.file_digest(path)
            shutil.copyfile(path, workspace / name)
    (workspace / 'CONTEXT.md').write_bytes(CONTEXT.encode())
    expected['CONTEXT.md'] = e.r.digest(CONTEXT.encode())
    e.require(e.r.inventory(workspace) == expected, 'Staged review bytes differ')
    e.require(inventory_hash(e.r.inventory(original)) == ORIGINAL_SHA256, 'Original evidence changed')
    size = sum((workspace / path).stat().st_size for path in expected) + len(PROMPT.encode())
    e.require(size <= LIMITS['inputBytes'], 'Complete input exceeds cap')
    return {'inventorySha256': inventory_hash(expected), 'bytesIncludingPrompt': size}


def identity(workspace, runtime):
    return {'operation': OPERATION, 'runtime': runtime, 'limits': LIMITS,
            'sourceCommit': e.git('rev-parse', 'HEAD'), 'sourceInventory': e.r.source_inventory(),
            'adapterSha256': e.file_digest(pathlib.Path(__file__)), 'promptSha256': e.r.digest(PROMPT.encode()),
            'originalSha256': ORIGINAL_SHA256, 'input': stage(workspace)}


def qualify(output):
    output = e.retained(output)
    e.require(not output.exists(), 'Use a fresh qualification directory')
    os.mkdir(output, 0o700)
    runtime = e.codex_runtime(CLI_VERSION, explicit_model=True)
    parser = e.validate_exec_parser(runtime, output)
    boundaries = e.boundary_probe(output, runtime)
    with tempfile.TemporaryDirectory(prefix='routing-review-only-', dir='/private/tmp') as directory:
        workspace = pathlib.Path(directory)
        bound = identity(workspace, runtime)
        raw = PROMPT.encode() + b''.join((workspace / path).read_bytes() for path in sorted(e.r.inventory(workspace)))
        controls = {}
        # Keep qualification captures temporary: they echo the original private evidence.
        with tempfile.TemporaryDirectory(prefix='routing-review-controls-', dir='/private/tmp') as captures:
            for name, trace_bytes, response_bytes, overflow in [
                ('complete', LIMITS['traceBytes'], LIMITS['responseBytes'], None),
                ('trace-overflow', LIMITS['traceBytes'] + 1, 0, 'trace'),
                ('response-overflow', len(raw), LIMITS['responseBytes'] + 1, 'response'),
            ]:
                target = pathlib.Path(captures) / name
                control = e.capture([sys.executable, '-c', ECHO, str(trace_bytes), str(response_bytes)],
                                    workspace, PROMPT, target, 5, trace_cap=LIMITS['traceBytes'],
                                    response_cap=LIMITS['responseBytes'])
                status = 'output-limit' if overflow else 'completed'
                e.require(control['status'] == status and control['overflowStream'] == overflow
                          and control['processGroupLeaderExited'], f'{name}: wrong status or incomplete cleanup')
                if overflow:
                    cap = LIMITS[overflow + 'Bytes']
                    e.require(control['overflowObservedBytesAtLeast'] == cap + 1, f'{name}: wrong overflow bound')
                else:
                    e.require((target / 'trace.txt').read_bytes() == raw.ljust(trace_bytes, b'x')
                              and (target / 'response.json').read_bytes() == b'y' * response_bytes,
                              'Complete representative capture differs')
                controls[name] = control
    e.require(not workspace.exists() and not pathlib.Path(captures).exists(), 'Qualification scratch survived')
    original = e.evidence_root() / ROOT_NAME
    e.require(inventory_hash(e.r.inventory(original)) == ORIGINAL_SHA256, 'Original evidence changed')
    proof = {'identity': bound, 'parser': parser, 'boundaries': boundaries, 'controls': controls,
             'modelSessions': 0, 'scratchRemoved': True, 'originalsUnchanged': True}
    e.r.save(output / 'qualification.json', proof)
    return proof


def validate_approval(approval, proof_path, bound):
    keys = {'operation', 'explicitUserApproval', 'authorizationId', 'requestedBy', 'requestedAt',
            'validUntil', 'qualificationSha256', 'usageAcknowledgement'}
    e.require(isinstance(approval, dict) and set(approval) == keys
              and approval['operation'] == OPERATION and approval['explicitUserApproval'] is True
              and approval['usageAcknowledgement'] == ACKNOWLEDGEMENT,
              'Fresh review-only approval required')
    e.require(isinstance(approval['authorizationId'], str)
              and bool(re.fullmatch(r'BLE274-[A-Za-z0-9._-]{1,84}', approval['authorizationId']))
              and isinstance(approval['requestedBy'], str) and bool(approval['requestedBy'].strip()),
              'Explicit reviewer authorization identity and requester required')
    start, end = (e.parse_time(approval[key]) for key in ('requestedAt', 'validUntil'))
    e.require(start <= time.time() < end and 0 < end - start <= 86400, 'Review authorization expired or invalid')
    proof = e.r.load(proof_path)
    e.require(approval['qualificationSha256'] == e.file_digest(proof_path) and proof.get('identity') == bound
              and proof.get('modelSessions') == 0 and proof.get('scratchRemoved') is True
              and proof.get('originalsUnchanged') is True
              and all(proof.get('parser', {}).get(key) is True for key in ('recognizedReviewedFlags', 'unknownFlagRejected'))
              and all(proof.get('boundaries', {}).get(key) is True for key in (
                  'visibleRead', 'outsideReadDenied', 'protectedEvidenceReadDenied', 'outsideWriteDenied',
                  'hostLoopbackControlReached', 'sandboxNetworkDenied', 'hiddenControllerExcluded'))
              and all(proof.get('controls', {}).get(key, {}).get('status') == status for key, status in (
                  ('complete', 'completed'), ('trace-overflow', 'output-limit'), ('response-overflow', 'output-limit'))),
              'Exact current offline qualification required')


def run(output, qualification, approval_path):
    output = e.retained(output)
    proof_path = e.retained(qualification) / 'qualification.json'
    approval = e.r.load(e.retained(approval_path))
    runtime = e.codex_runtime(CLI_VERSION, explicit_model=True)
    e.require(not e.git('status', '--porcelain'), 'Use a clean, reviewed checkout')
    with tempfile.TemporaryDirectory(prefix='routing-review-only-', dir='/private/tmp') as directory:
        workspace = pathlib.Path(directory)
        bound = identity(workspace, runtime)
        e.require(bound['sourceCommit'] == e.git('rev-parse', 'origin/main'), 'Use current accepted main')
        validate_approval(approval, proof_path, bound)
        os.mkdir(output, 0o700)
        session = {**approval, 'model': e.MODEL, 'reasoningEffort': e.EFFORT}
        e.claim_authorization(approval)
        metadata = e.run_session(runtime, workspace, output / 'reviewer', PROMPT, session,
                                 LIMITS['seconds'], 'independent-review', time.monotonic() + LIMITS['seconds'],
                                 trace_cap=LIMITS['traceBytes'], response_cap=LIMITS['responseBytes'])
        e.require(inventory_hash(e.r.inventory(e.evidence_root() / ROOT_NAME)) == ORIGINAL_SHA256,
                  'Original evidence changed')
        if metadata['status'] == 'completed':
            try:
                e.validate_review(output / 'reviewer' / 'response.json')
            except (ValueError, OSError, AttributeError):
                metadata['status'] = 'invalid-review-artifact'
                e.r.save(output / 'reviewer' / 'metadata.json', metadata)
    return metadata


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='operation', required=True)
    commands.add_parser('qualify').add_argument('--output', required=True)
    execute = commands.add_parser('run')
    for flag in ('--output', '--qualification', '--approval'):
        execute.add_argument(flag, required=True)
    execute.add_argument('--execute-review', required=True, action='store_true')
    args = parser.parse_args()
    if args.operation == 'qualify':
        proof = qualify(args.output)
        print(json.dumps({'modelSessions': 0, 'input': proof['identity']['input'], 'limits': LIMITS}))
    else:
        metadata = run(args.output, args.qualification, args.approval)
        print(json.dumps(metadata))
        if metadata['status'] != 'completed':
            raise SystemExit(2)


if __name__ == '__main__':
    main()
