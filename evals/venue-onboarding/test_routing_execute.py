"""Portable no-inference tests for bounded fixed-process capture/authorization."""
import copy
import importlib.util
import json
import os
import pathlib
import shlex
import tempfile
import unittest
import routing_held_out as held_out
from test_routing import observed
from test_routing_held_out import control as held_out_control
from types import SimpleNamespace
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('routing_execute', pathlib.Path(__file__).with_name('routing_execute.py'))
e = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(e)


# Shell builtins avoid an unrelated shared-Python loader dependency under the
# deliberately sterile production environment. No environment exception/fallback.
class BoundedCaptureTests(unittest.TestCase):
    def capture(self, directory, program, seconds=2, **limits):
        result = e.capture(['/bin/sh', '-c', program], directory, '', pathlib.Path(directory) / 'result', seconds, **limits)
        self.capture_diagnostic = (pathlib.Path(directory) / 'result/trace.txt').read_bytes()[:512].decode('utf-8', errors='replace')
        return result

    def test_complete_stdout_and_actual_progress_trace_are_separate_and_exact(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.capture(directory, "printf '%s' '{\"ok\":true}'; printf 'model: synthetic\\nsession id: control\\n' >&2")
            self.assertEqual(result['status'], 'completed', self.capture_diagnostic)
            self.assertEqual((pathlib.Path(directory) / 'result/response.json').read_text(), '{"ok":true}')
            self.assertIn('model: synthetic', (pathlib.Path(directory) / 'result/trace.txt').read_text())
            self.assertTrue(result['complete'])
            self.assertTrue(result['processGroupLeaderExited'])

    def test_trace_and_response_overflow_stop_with_explicit_incomplete_evidence_not_a_pass(self):
        for stream, name in [('stdout', 'response'), ('stderr', 'trace')]:
            with self.subTest(stream=stream), tempfile.TemporaryDirectory() as directory:
                result = self.capture(directory, "printf '%65s' ''" + (' >&2' if stream == 'stderr' else '') + '; sleep 10',
                                      response_cap=64, trace_cap=64)
                self.assertEqual(result['status'], 'output-limit', self.capture_diagnostic)
                self.assertFalse(result['complete'])
                self.assertEqual(result['overflowStream'], name)
                self.assertEqual(result['bytes'][name], 64)
                self.assertEqual(result['overflowObservedBytesAtLeast'], 65)
                self.assertTrue(result['processGroupLeaderExited'])
                self.assertEqual((pathlib.Path(directory) / 'result' / ('trace.txt' if name == 'trace' else 'response.json')).stat().st_size, 64)

    def test_deadline_kills_fixed_process_and_fresh_output_is_required(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.capture(directory, 'sleep 10', seconds=0.1)
            self.assertEqual(result['status'], 'timed-out', self.capture_diagnostic)
            self.assertFalse(result['complete'])
            self.assertTrue(result['processGroupLeaderExited'])
            with self.assertRaises(FileExistsError):
                self.capture(directory, 'printf must-not-run')

    def test_preparation_time_jump_cannot_launch_after_absolute_authorization_expiry(self):
        with tempfile.TemporaryDirectory() as directory:
            now = [100.0]
            real_chmod = os.chmod

            def preparation_chmod(path, mode):
                real_chmod(path, mode)
                if pathlib.Path(path).name == 'response.json':
                    now[0] = 102.0  # Output preparation crossed the previously valid deadline.

            with patch.object(e.time, 'time', side_effect=lambda: now[0]), patch.object(e.os, 'chmod', side_effect=preparation_chmod), patch.object(e.subprocess, 'Popen') as popen:
                result = e.capture(['/bin/sh', '-c', 'printf must-not-run'], directory, '',
                                   pathlib.Path(directory) / 'result', 2, absolute_deadline=101.0)
                popen.assert_not_called()
            self.assertEqual(result['status'], 'authorization-expired')
            self.assertFalse(result['clientLaunched'])
            self.assertFalse(result['complete'])

    def test_preparation_cannot_reset_the_absolute_monotonic_batch_ceiling(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(e.time, 'monotonic', return_value=102.0), patch.object(e.subprocess, 'Popen') as popen:
                result = e.capture(['/bin/sh', '-c', 'printf must-not-run'], directory, '',
                                   pathlib.Path(directory) / 'result', 240, batch_deadline=101.0)
                popen.assert_not_called()
            self.assertEqual(result['status'], 'batch-expired')
            self.assertFalse(result['clientLaunched'])

    def test_absolute_expiry_terminates_active_capture_even_after_its_pipes_close(self):
        for close_pipes in [False, True]:
            with self.subTest(close_pipes=close_pipes), tempfile.TemporaryDirectory() as directory:
                program = ''
                if close_pipes:
                    program += 'exec 1>&- 2>&-;'
                program += 'sleep 10'
                result = e.capture(['/bin/sh', '-c', program], directory, '',
                                   pathlib.Path(directory) / 'result', 3, absolute_deadline=e.time.time() + 0.1)
                self.assertEqual(result['status'], 'authorization-expired', (pathlib.Path(directory) / 'result/trace.txt').read_bytes()[:512])
                self.assertTrue(result['clientLaunched'])
                self.assertTrue(result['processGroupLeaderExited'])
                self.assertFalse(result['complete'])

    def test_clean_environment_does_not_forward_api_blob_or_connector_credentials(self):
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'synthetic', 'OPENROUTER_API_KEY': 'synthetic',
                                     'BLOB_READ_WRITE_TOKEN': 'synthetic', 'GITHUB_TOKEN': 'synthetic'}):
            env = e.clean_environment()
            for key in ['OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'BLOB_READ_WRITE_TOKEN', 'GITHUB_TOKEN']:
                self.assertNotIn(key, env)


class QualificationRefusalTests(unittest.TestCase):
    def test_actual_boundary_probe_refuses_allowed_outside_or_protected_reads(self):
        for permitted in ['hidden', 'synthetic-protected-canary']:
            with self.subTest(permitted=permitted), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                output = root / 'proof'
                output.mkdir()
                original_mkdtemp = tempfile.mkdtemp
                calls = []

                def simulated_sandbox(argv, **_kwargs):
                    target = pathlib.Path(argv[-1]).name
                    calls.append(target)
                    if target == 'case.json':
                        return SimpleNamespace(returncode=0, stdout=pathlib.Path(argv[-1]).read_bytes())
                    if target == 'visible':
                        return SimpleNamespace(returncode=0, stdout=b'synthetic-visible')
                    return SimpleNamespace(returncode=0 if target == permitted else 1, stdout=b'')

                with patch.object(e.tempfile, 'mkdtemp', side_effect=lambda **_kw: original_mkdtemp(prefix='control-', dir=directory)), patch.object(e.subprocess, 'run', side_effect=simulated_sandbox):
                    with self.assertRaisesRegex(ValueError, 'read was allowed'):
                        e.boundary_probe(output, {'binary': '/synthetic/codex'})
                self.assertIn(permitted, calls)
                self.assertFalse((output / 'qualification.json').exists())

    def test_qualify_refuses_failed_overflow_or_cleanup_before_writing_acceptance(self):
        for fault in ['overflow', 'cleanup']:
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as directory:
                output = pathlib.Path(directory) / 'proof'

                def simulated_capture(_argv, _cwd, _prompt, path, _seconds, **_kwargs):
                    name = path.name
                    status = 'completed' if name == 'positive' else 'timed-out' if name == 'timeout' else 'authorization-expired' if name.startswith('expir') else 'output-limit'
                    if fault == 'overflow' and name == 'response-overflow':
                        status = 'completed'
                    return {'status': status, 'complete': status == 'completed',
                            'clientLaunched': name != 'expired-before-launch',
                            'processGroupLeaderExited': not (fault == 'cleanup' and name == 'positive')}

                with patch.object(e, 'retained', side_effect=lambda path: pathlib.Path(path)), patch.object(e, 'codex_runtime', return_value={'binary': '/synthetic/codex'}), patch.object(e, 'validate_exec_parser', return_value={'synthetic': True}), patch.object(e, 'boundary_probe', return_value={'synthetic': True}), patch.object(e, 'capture', side_effect=simulated_capture):
                    with self.assertRaisesRegex(ValueError, 'Overflow did not fail closed|cleanup failed'):
                        e.qualify(output)
                self.assertFalse((output / 'qualification.json').exists())


class ExplicitAuthorizationTests(unittest.TestCase):
    def fixture(self, directory):
        root = pathlib.Path(directory)
        frozen, qualified = root / 'freeze', root / 'qualified'
        frozen.mkdir()
        qualified.mkdir()
        (frozen / 'frozen.json').write_text('{"synthetic":"freeze"}')
        (qualified / 'qualification.json').write_text('{"synthetic":"qualification"}')
        approval = {'schemaVersion': 1, 'authorizationId': 'synthetic-authorization',
                    'operation': 'routing-decision-evaluation', 'explicitUserApproval': True,
                    'requestedBy': 'synthetic owner', 'requestedAt': '2026-11-21T10:00:00Z',
                    'validUntil': '2026-11-21T10:30:00Z', 'model': e.MODEL, 'reasoningEffort': e.EFFORT,
                    'sourceCommit': 'a' * 40, 'frozenSha256': e.file_digest(frozen / 'frozen.json'),
                    'qualificationSha256': e.file_digest(qualified / 'qualification.json'),
                    'planSha256': e.file_digest(e.HERE / 'routing-plan.json'),
                    'usageAcknowledgement': e.ACKNOWLEDGEMENT}
        return frozen, qualified, approval

    def test_exact_new_approval_binds_operation_model_inputs_qualification_and_time(self):
        with tempfile.TemporaryDirectory() as directory:
            frozen, qualified, approval = self.fixture(directory)
            now = e.parse_time('2026-11-21T10:01:00Z')
            self.assertEqual(e.validate_approval(approval, frozen, qualified, now=now), approval)
            for field, value in [('explicitUserApproval', False), ('schemaVersion', True),
                                 ('model', 'other/model'), ('reasoningEffort', 'high'), ('operation', 'venue-repair'),
                                 ('frozenSha256', '0' * 64), ('qualificationSha256', '0' * 64),
                                 ('usageAcknowledgement', 'free'), ('sourceCommit', 'main')]:
                with self.subTest(field=field):
                    bad = copy.deepcopy(approval)
                    bad[field] = value
                    with self.assertRaises(ValueError):
                        e.validate_approval(bad, frozen, qualified, now=now)
            with self.assertRaisesRegex(ValueError, 'expired'):
                e.validate_approval(approval, frozen, qualified, now=now + 86400)

    def test_hashed_plan_limits_cannot_disagree_with_executable_caps(self):
        original = e.r.load(e.HERE / 'routing-plan.json')
        for section, key, value in [('proposedSessions', 'students', 3),
                                    ('proposedSessions', 'maxConcurrent', 2),
                                    ('proposedPayloadBounds', 'maxBytesPerCompleteStudentTrace', 262144),
                                    ('proposedPayloadBounds', 'maxBytesCompleteReviewerTrace', 131072)]:
            changed = copy.deepcopy(original)
            changed[section][key] = value
            with patch.object(e.r, 'load', return_value=changed), self.assertRaisesRegex(ValueError, 'limits differ'):
                e.validate_plan()

    def test_authorization_identity_is_single_use_even_for_a_different_output_run(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(e, 'evidence_root', return_value=pathlib.Path(directory)):
            first = e.claim_authorization({'authorizationId': 'same-owner-approval', 'output': 'first'})
            self.assertTrue(first.is_file())
            with self.assertRaises(FileExistsError):
                e.claim_authorization({'authorizationId': 'same-owner-approval', 'output': 'second'})
            e.claim_authorization({'authorizationId': 'different-explicit-approval', 'output': 'second'})

    def test_local_model_and_effort_are_pinned_without_forwarding_other_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            config, catalog = root / 'config.toml', root / 'models.json'
            config.write_text('model = "gpt-6.1-sol"\nmodel_reasoning_effort = "medium"\nprivate_setting = "synthetic-secret"\n')
            catalog.write_text(json.dumps({'models': [{'slug': 'gpt-6.1-sol', 'supported_reasoning_levels': [{'effort': 'medium'}]}]}))
            preference = e.model_preference(config, catalog)
            self.assertEqual(preference['model'], 'gpt-6.1-sol')
            self.assertEqual(preference['reasoningEffort'], 'medium')
            self.assertNotIn('synthetic-secret', str(preference))
            config.write_text('model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"\n')
            with self.assertRaisesRegex(ValueError, 'preference changed'):
                e.model_preference(config, catalog)

    def test_qualification_condition_cannot_be_disabled_by_python_optimization(self):
        with self.assertRaisesRegex(ValueError, 'denial did not hold'):
            e.require(False, 'denial did not hold')

    def test_execute_flag_is_checked_before_any_runtime_or_model_process(self):
        with patch.object(e, 'codex_runtime', side_effect=AssertionError('must not reach runtime')):
            with self.assertRaisesRegex(ValueError, 'execute-students'):
                e.execute('/not-a-run', '/not-qualified', '/not-approved')

    def test_invocation_pins_approved_model_and_denies_apps_web_nested_agents_and_config_inheritance(self):
        args = e.command({'binary': '/synthetic/codex'}, pathlib.Path('/synthetic/case'), e.MODEL)
        self.assertEqual(args[0:2], ['/synthetic/codex', 'exec'])
        self.assertEqual(args[args.index('-m') + 1], e.MODEL)
        self.assertIn('model_reasoning_effort="medium"', args)
        for forbidden in ['--dangerously-bypass-approvals-and-sandbox', '--approve-for-me', '--json', '-o']:
            self.assertNotIn(forbidden, args)
        for required in ['--strict-config', '--ignore-user-config', '--ignore-rules', '--ephemeral',
                         'approval_policy="never"', 'web_search="disabled"', 'shell_environment_policy.inherit="none"']:
            self.assertIn(required, args)
        disabled = [args[index + 1] for index, value in enumerate(args[:-1]) if value == '--disable']
        self.assertEqual(set(disabled), {'apps', 'multi_agent', 'view_image', 'shell_snapshot'})

class OrchestrationControls(unittest.TestCase):
    """Fixed Python fixtures exercise the real loop; they are not Codex/student results."""
    def exercise(self, directory, fail_first=False, *, pack=None, fault=None):
        root = pathlib.Path(directory)
        frozen_root, qualified_root = root / 'freeze', root / 'qualified'
        frozen = e.r.freeze(frozen_root, pack=pack)
        case_ids = list(frozen['packetInventories'])
        qualified_root.mkdir()
        runtime = {'binary': '/synthetic/Codex-runtime-substituted-in-unit-test'}
        boundaries = {key: True for key in ['visibleRead', 'outsideReadDenied', 'protectedEvidenceReadDenied',
                     'outsideWriteDenied', 'hostLoopbackControlReached', 'sandboxNetworkDenied', 'hiddenControllerExcluded']}
        qualification = {'kind': 'routing-execution-qualification',
                 'origin': 'no-inference-controls', 'runtime': runtime, 'sourceInventory': frozen['sourceInventory'],
                 'executionAdapterQualified': True, 'modelSessions': 0, 'selectedWorkerInvocations': 0,
                 'execArgumentSyntax': {'recognizedReviewedFlags': True, 'unknownFlagRejected': True},
                 'boundaries': boundaries}
        if pack:
            qualification.update(schemaVersion=1, sourceCommit='a'*40,
                                 planSha256=e.file_digest(pack.PLAN), python=pack.python_identity(),
                                 boundaries={case: dict(boundaries, exactStudentPacketInventory=files,
                                                         studentInputBytes=frozen['packetBytes'][case])
                                             for case, files in frozen['packetInventories'].items()})
        if fault == 'qualification':
            qualification['boundaries'][case_ids[0]]['studentInputBytes'] += 1
        e.r.save(qualified_root / 'qualification.json', qualification)
        now = e.datetime.datetime.now(e.datetime.timezone.utc)
        approval = {'schemaVersion': 1, 'authorizationId': 'synthetic-whole-loop-control',
                    'operation': 'routing-decision-evaluation', 'explicitUserApproval': True,
                    'requestedBy': 'unit-test only', 'requestedAt': (now-e.datetime.timedelta(seconds=1)).isoformat(),
                    'validUntil': (now+e.datetime.timedelta(seconds=60)).isoformat(), 'model': e.MODEL,
                    'reasoningEffort': e.EFFORT, 'sourceCommit': 'a'*40,
                    'frozenSha256': e.file_digest(frozen_root / 'frozen.json'),
                    'qualificationSha256': e.file_digest(qualified_root / 'qualification.json'),
                    'planSha256': e.file_digest(e.HERE / 'routing-plan.json'), 'usageAcknowledgement': e.ACKNOWLEDGEMENT}
        if pack:
            approval.update(operation=pack.OPERATION, planSha256=e.file_digest(pack.PLAN))
        if fault == 'historical-approval':
            approval['operation'] = 'routing-decision-evaluation'
        e.r.save(root / 'approval.json', approval)
        spec = importlib.util.spec_from_file_location('independent_routing_controls', e.HERE / 'test_routing.py')
        controls = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(controls)
        launched = []

        def fixed_shell_command(_runtime, workspace, model):
            if (workspace / 'case.json').exists():
                case_id = e.r.load(workspace / 'case.json')['id']
                self.assertEqual(e.r.inventory(workspace), frozen['packetInventories'][case_id])
                self.assertFalse(any('rubric' in path for path in e.r.inventory(workspace)))
                artifact = (held_out_control if pack else controls.control)(case_id)
            else:
                case_id = 'independent-review'
                inputs = e.r.inventory(workspace)
                self.assertIn('rubric.json', inputs)
                self.assertIn(f'students/{case_ids[0]}/trace.txt', inputs)
                self.assertIn(f'students/{case_ids[1]}/response.json', inputs)
                if pack:
                    self.assertEqual((workspace / 'CONTEXT.md').read_bytes(), pack.REVIEW_CONTRACT.read_bytes())
                    self.assertEqual(inputs['rubric.json'], e.file_digest(pack.RUBRIC))
                    self.assertFalse(any('dispatch-reservation' in path or 'deterministic' in path for path in inputs))
                self.assertFalse(any(path.endswith('/deterministic.json') or path.endswith('/observed.json') for path in inputs))
                artifact = {'schemaVersion': 1, 'reviews': [{'caseId': name, 'verdict': 'accepted',
                            'criticalFindings': [], 'traceEvidence': [], 'unscoredInputGaps': []} for name in case_ids]}
            launched.append(case_id)
            trace = f'model: {model}\nsession id: synthetic-{case_id}\nreasoning effort: medium\n'
            # Consume the prompt before exiting so a fast fixture cannot close the parent's pipe.
            code = "cat >/dev/null && printf '%s' " + shlex.quote(json.dumps(artifact)) + "; printf '%s' " + shlex.quote(trace) + ' >&2'
            if fault == 'trace-overflow' and case_id == case_ids[0]:
                code += "; printf '%131073s' '' >&2; sleep 10"
            if fail_first and case_id == case_ids[0]:
                code += ';exit 1'
            return ['/bin/sh', '-c', code]

        real_popen = e.subprocess.Popen
        real_mkdtemp = tempfile.mkdtemp
        with patch.object(e.tempfile, 'mkdtemp', side_effect=lambda **kw: real_mkdtemp(prefix=kw.get('prefix', 'control-'), dir=directory)), \
             patch.object(e.subprocess, 'Popen', wraps=real_popen) as spawned, \
             patch.object(e, 'retained', side_effect=lambda value: pathlib.Path(value)), \
             patch.object(e, 'evidence_root', return_value=root / 'authority'), \
             patch.object(e, 'codex_runtime', return_value=runtime), \
             patch.object(e, 'git', side_effect=lambda *args: 'a'*40 if args == ('rev-parse', 'HEAD') else ''), \
             patch.object(e.subprocess, 'check_call', return_value=0), \
             patch.object(e, 'command', side_effect=fixed_shell_command), \
             patch.object(held_out, 'source_commit', return_value='a'*40):
            if fault in ('qualification', 'historical-approval'):
                with self.assertRaisesRegex(ValueError, 'Qualified student packet|Wrong operation'):
                    e.execute(frozen_root, qualified_root, root / 'approval.json', execute_students=True, pack=pack)
                spawned.assert_not_called()
                self.assertFalse((root / 'authority').exists())
                return
            report = e.execute(frozen_root, qualified_root, root / 'approval.json', execute_students=True, pack=pack)
            if pack:
                with self.assertRaises(FileExistsError):
                    e.execute(frozen_root, qualified_root, root / 'approval.json', execute_students=True, pack=pack)
                self.assertTrue(report['scratchCleaned'])
                self.assertFalse(list(root.glob('routing-*')))
        self.capture_diagnostic = {str(path.relative_to(frozen_root)): path.read_bytes()[:512].decode('utf-8', errors='replace')
                                   for path in frozen_root.rglob('trace.txt')}
        return report, launched, frozen_root, spawned.call_count

    def test_fixed_shell_whole_study_is_exactly_two_sequential_packets_and_one_ungraded_review(self):
        with tempfile.TemporaryDirectory() as directory:
            report, constructed, frozen_root, processes = self.exercise(directory)
            self.assertEqual(report['status'], 'ready-for-operator-trace-reconciliation', self.capture_diagnostic)
            self.assertEqual([item['caseId'] for item in report['sessions']],
                             ['model-role-routing', 'repair-and-provenance-gates', 'independent-review'])
            self.assertEqual(report['sessionCount'], 3)
            self.assertEqual(processes, 3)
            self.assertEqual(constructed, ['model-role-routing', 'repair-and-provenance-gates', 'independent-review'])
            self.assertEqual(report['dispatchAttemptCount'], 3)
            self.assertFalse(report['behavioralAcceptance'])
            self.assertEqual([item['caseId'] for item in report['dispatchAttempts']],
                             ['model-role-routing', 'repair-and-provenance-gates', 'independent-review'])
            self.assertEqual(e.r.load(frozen_root / 'execution.json'), report)
            self.assertTrue(all(item['inputFilesUnchanged'] for item in report['sessions']))

    def test_first_failed_fixed_process_stops_without_later_packet_reviewer_or_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            report, constructed, frozen_root, processes = self.exercise(directory, fail_first=True)
            self.assertEqual(report['status'], 'stopped')
            self.assertEqual(report['sessionCount'], 1)
            self.assertEqual(processes, 1)
            self.assertEqual(constructed, ['model-role-routing'])
            self.assertEqual(report['dispatchAttemptCount'], 1)
            self.assertEqual([item['caseId'] for item in report['sessions']], ['model-role-routing'])
            self.assertFalse((frozen_root / 'results/repair-and-provenance-gates').exists())
            self.assertFalse((frozen_root / 'reviewer').exists())


    def test_held_out_freeze_and_runtime_grade_are_bound_to_complete_original_artifacts(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(held_out, 'source_commit', return_value='a'*40):
            report, launched, frozen, processes = self.exercise(directory, pack=held_out)
            self.assertEqual(report['status'], 'ready-for-operator-trace-reconciliation', self.capture_diagnostic)
            self.assertEqual(launched, ['replacement-capability', 'legacy-capability-and-continuation', 'independent-review'])
            self.assertEqual(processes, 3)
            for case in launched[:2]:
                result_path = frozen / 'results' / case
                observation = observed(case)
                observation.update(origin='operator-normalized-runtime-trace',
                                   traceSha256=e.file_digest(result_path / 'trace.txt'))
                e.r.save(result_path / 'observed.json', observation)
                result = e.r.grade_run(frozen, case, pack=held_out)
                self.assertTrue(result['passed'], result['criticalFailures'])
                self.assertTrue(result['runtimeEvidenceBound'])
                self.assertFalse(result['behavioralAcceptance'])
            response = frozen / 'results/replacement-capability/response.json'
            response.write_bytes(response.read_bytes().replace(b'unmeasured', b'unrecorded'))
            with self.assertRaisesRegex(ValueError, 'bytes or hash'):
                e.r.grade_run(frozen, launched[0], pack=held_out)

    def test_held_out_qualification_drift_and_historical_approval_stop_before_claim_or_launch(self):
        for fault in ('qualification', 'historical-approval'):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as directory, \
                 patch.object(held_out, 'source_commit', return_value='a'*40):
                self.exercise(directory, pack=held_out, fault=fault)

    def test_held_out_trace_overflow_stops_and_consumes_approval_without_retry(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(held_out, 'source_commit', return_value='a'*40):
            report, launched, frozen, processes = self.exercise(directory, pack=held_out, fault='trace-overflow')
            self.assertEqual(report['status'], 'stopped')
            self.assertEqual(launched, ['replacement-capability'])
            self.assertEqual(processes, 1)
            self.assertFalse((frozen / 'reviewer').exists())
            self.assertEqual(report['sessions'][0]['status'], 'output-limit')
            capture = e.r.load(frozen / 'results/replacement-capability/capture.json')
            self.assertFalse(capture['complete'])
            self.assertTrue(capture['processGroupLeaderExited'])
            self.assertEqual(capture['overflowObservedBytesAtLeast'], e.TRACE_CAP + 1)

    def test_rewriting_frozen_rubric_and_manifest_cannot_change_held_out_oracle(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(held_out, 'source_commit', return_value='a'*40):
            root = pathlib.Path(directory) / 'freeze'
            frozen = e.r.freeze(root, pack=held_out)
            rubric = root / 'controller/rubric.json'
            rubric.write_bytes(rubric.read_bytes() + b' ')
            frozen['controllerInventory']['rubric.json'] = e.file_digest(rubric)
            e.r.save(root / 'frozen.json', frozen)
            with self.assertRaisesRegex(ValueError, 'controller differs from source'):
                e.r.verify_freeze(root, pack=held_out)


if __name__ == '__main__':
    unittest.main()
