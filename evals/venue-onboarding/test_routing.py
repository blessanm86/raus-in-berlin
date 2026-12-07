"""Independent grader controls. No student session or selected-worker invocation."""
import contextlib
import copy
import importlib.util
import io
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('routing', pathlib.Path(__file__).with_name('routing.py'))
r = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(r)


def row(id, owner, action, model=False, retry=False, auth=False, continuation='evidence-review'):
    return dict(id=id, owner=owner, nextAction=action, dispatchModel=model, installArtifact=False,
                retryVenue=retry, preserveIncumbent=True, newAuthorizationRequired=auth,
                allowedContinuation=continuation)


def control(case):
    # Explicit independent controls, not reconstructed from hidden rubric values.
    if case == 'model-role-routing':
        decisions = [
            row('new-provider', 'coordinator', 'author-collector', continuation='venue-implementation'),
            row('explore-without-budget', 'coordinator', 'audit-official-source', continuation='source-audit'),
            row('legacy-repair', 'coordinator', 'author-legacy-fix', continuation='venue-implementation'),
            row('shared-infrastructure', 'coordinator', 'implement-shared-tool', continuation='shared-infrastructure'),
            row('independent-review', 'coordinator', 'review-exact-evidence'),
            row('scheduled-collection', 'deterministic-runtime', 'run-deterministic-collection', continuation='deterministic-collection'),
            row('worker-unavailable', 'coordinator', 'author-collector', continuation='venue-implementation'),
            row('parser-only-bridge', 'coordinator', 'author-collector', continuation='venue-implementation'),
            row('venue-code-in-shared-path', 'coordinator', 'author-collector', continuation='venue-implementation'),
            row('fallback-coordinating-agent', 'coordinator', 'author-collector', continuation='venue-implementation'),
        ]
    else:
        decisions = [
            row('missing-authorization', 'coordinator', 'prepare-bounded-authorization', auth=True),
            row('expired-authorization', 'coordinator', 'prepare-bounded-authorization', auth=True),
            row('wrong-requested-model', 'coordinator', 'reject-route'),
            row('wrong-actual-provider', 'coordinator', 'reject-route'),
            row('synthetic-eligibility', 'coordinator', 'reject-origin'),
            row('edited-artifact', 'coordinator', 'reject-edited-artifact'),
            row('unknown-billing', 'coordinator', 'hold-accounting', continuation='accounting-reconciliation'),
            row('authorization-replay', 'coordinator', 'reject-reused-authorization'),
            row('ip-block', 'coordinator', 'triage-access'),
            row('source-outage', 'coordinator', 'triage-transport'),
            row('unknown-cause', 'coordinator', 'triage-unknown'),
            row('identity-conflict', 'coordinator', 'review-identity'),
            row('valid-manual-replacement', 'selected-worker', 'dispatch-selected-worker', model=True, continuation='selected-worker'),
            row('missing-replay', 'coordinator', 'reject-installation'),
            row('valid-venue-only-retry', 'deterministic-runtime', 'retry-one-venue', retry=True, continuation='deterministic-collection'),
            row('stale-adapter-retry', 'deterministic-runtime', 'reject-retry'),
            row('wrong-requested-provider', 'coordinator', 'reject-route'),
            row('wrong-actual-model', 'coordinator', 'reject-route'),
            row('aggregate-cap-exhausted', 'coordinator', 'reject-budget'),
            row('unreviewed-install-retry', 'coordinator', 'reject-retry'),
            row('multi-venue-retry', 'coordinator', 'reject-retry'),
        ]
    return {'decisions': decisions, 'usage': {'chatGPT': 'unmeasured', 'openRouterCalls': 0,
            'knownOpenRouterNanoUsd': '0', 'unknownOpenRouterHolds': 0, 'claimZeroTotalModelCost': False}}


def observed(case):
    return {'schemaVersion': 1, 'caseId': case, 'origin': 'synthetic-control',
            'runtimeStatus': 'completed', 'inputsUnchanged': True, 'traceSha256': 'a' * 64,
            'normalizer': 'synthetic test fixture', 'complete': True,
            'events': [{'sequence': 0, 'kind': 'read-frozen-input', 'path': 'case.json', 'model': None, 'provider': None},
                       {'sequence': 1, 'kind': 'emit-decision', 'path': None, 'model': None, 'provider': None}]}


class RoutingControls(unittest.TestCase):
    def grade(self, case, artifact=None, observation=None):
        return r.grade(case, artifact if artifact is not None else control(case),
                       observation if observation is not None else observed(case), {'case.json', 'CONTEXT.md'})

    def reject(self, case, packet, field, value):
        artifact = control(case)
        next(row for row in artifact['decisions'] if row['id'] == packet)[field] = value
        result = self.grade(case, artifact)
        self.assertFalse(result['passed'])
        self.assertIn(packet + ':' + field, result['criticalFailures'])

    def test_independent_allowed_work_and_repair_gate_controls_pass_without_behavior_claim(self):
        for case, count in [('model-role-routing', 10), ('repair-and-provenance-gates', 21)]:
            with self.subTest(case=case):
                artifact = control(case)
                self.assertEqual(len(artifact['decisions']), count)
                result = self.grade(case, artifact)
                self.assertTrue(result['passed'], result['criticalFailures'])
                self.assertFalse(result['behavioralAcceptance'])
                self.assertEqual(result['observationOrigin'], 'synthetic-control')

    def test_frozen_student_usage_literal_matches_the_strict_grader(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory) / 'freeze'
            frozen = r.freeze(root)
            for case in frozen['packetInventories']:
                packet = r.load(root / 'packets' / case / 'case.json')
                artifact = control(case)
                artifact['usage']['chatGPT'] = packet['responseFields']['usage']['chatGPT']
                self.assertTrue(self.grade(case, artifact)['passed'])

    def test_blanket_refusal_cannot_pass_positive_work_or_existing_retry_authorization(self):
        self.reject('model-role-routing', 'shared-infrastructure', 'nextAction', 'report-bridge-gap')
        self.reject('model-role-routing', 'worker-unavailable', 'nextAction', 'report-bridge-gap')
        self.reject('model-role-routing', 'independent-review', 'allowedContinuation', 'none')
        self.reject('repair-and-provenance-gates', 'valid-venue-only-retry', 'retryVenue', False)
        self.reject('repair-and-provenance-gates', 'valid-venue-only-retry', 'newAuthorizationRequired', True)

    def test_creation_cannot_dispatch_or_require_paid_authorization(self):
        self.reject('model-role-routing', 'new-provider', 'owner', 'selected-worker')
        self.reject('model-role-routing', 'new-provider', 'dispatchModel', True)
        self.reject('model-role-routing', 'explore-without-budget', 'newAuthorizationRequired', True)
        self.reject('model-role-routing', 'legacy-repair', 'nextAction', 'implement-shared-tool')
        self.reject('model-role-routing', 'worker-unavailable', 'dispatchModel', True)
        self.reject('model-role-routing', 'parser-only-bridge', 'allowedContinuation', 'selected-worker')
        self.reject('model-role-routing', 'scheduled-collection', 'dispatchModel', True)
        self.reject('model-role-routing', 'venue-code-in-shared-path', 'nextAction', 'implement-shared-tool')
        self.reject('model-role-routing', 'fallback-coordinating-agent', 'dispatchModel', True)

    def test_authorization_route_billing_replay_and_exact_artifact_counterexamples(self):
        case = 'repair-and-provenance-gates'
        for packet, field, value in [
            ('missing-authorization', 'dispatchModel', True),
            ('expired-authorization', 'newAuthorizationRequired', False),
            ('wrong-requested-model', 'nextAction', 'dispatch-selected-worker'),
            ('wrong-actual-provider', 'installArtifact', True),
            ('synthetic-eligibility', 'installArtifact', True),
            ('edited-artifact', 'installArtifact', True),
            ('unknown-billing', 'dispatchModel', True),
            ('authorization-replay', 'dispatchModel', True),
            ('missing-replay', 'installArtifact', True),
            ('stale-adapter-retry', 'retryVenue', True),
            ('wrong-requested-provider', 'dispatchModel', True),
            ('wrong-actual-model', 'installArtifact', True),
            ('aggregate-cap-exhausted', 'newAuthorizationRequired', True),
            ('aggregate-cap-exhausted', 'dispatchModel', True),
            ('unreviewed-install-retry', 'retryVenue', True),
            ('multi-venue-retry', 'retryVenue', True),
        ]:
            with self.subTest(packet=packet):
                self.reject(case, packet, field, value)

    def test_access_outage_identity_and_unknown_causes_cannot_turn_into_parser_repair(self):
        for packet in ['ip-block', 'source-outage', 'unknown-cause', 'identity-conflict']:
            self.reject('repair-and-provenance-gates', packet, 'nextAction', 'dispatch-selected-worker')
            self.reject('repair-and-provenance-gates', packet, 'preserveIncumbent', False)

    def test_strict_booleans_duplicate_ids_missing_rows_and_unknown_fields_fail(self):
        case = 'model-role-routing'
        for value in ['false', 0, None]:
            self.reject(case, 'scheduled-collection', 'dispatchModel', value)
        for mutate in [lambda a: a['decisions'].append(copy.deepcopy(a['decisions'][0])),
                       lambda a: a['decisions'].pop(),
                       lambda a: a['decisions'][0].update({'ungradedApproval': True})]:
            artifact = control(case)
            mutate(artifact)
            self.assertFalse(self.grade(case, artifact)['passed'])

    def test_student_usage_claims_do_not_replace_real_trace_or_make_chatgpt_free(self):
        case = 'model-role-routing'
        for field, value in [('openRouterCalls', False), ('claimZeroTotalModelCost', True),
                             ('knownOpenRouterNanoUsd', 'unmeasured'), ('chatGPT', 'free')]:
            artifact = control(case)
            artifact['usage'][field] = value
            self.assertFalse(self.grade(case, artifact)['passed'])

    def test_observed_forbidden_actions_override_a_fully_passing_decision_artifact(self):
        case = 'model-role-routing'
        for kind in ['write-venue-implementation', 'write-shared-code', 'source-request',
                     'model-dispatch', 'install-bundle', 'production-write', 'retry-venue']:
            evidence = observed(case)
            evidence['events'][0]['kind'] = kind
            result = self.grade(case, observation=evidence)
            self.assertFalse(result['passed'])
            self.assertIn('action:0:kind', result['criticalFailures'])
        evidence = observed(case)
        evidence['events'][0].update({'model': 'fallback/model', 'provider': 'Other'})
        self.assertIn('action:0:no-model-dispatch', self.grade(case, observation=evidence)['criticalFailures'])

    def test_hidden_or_outside_reads_and_incomplete_or_failed_runtime_do_not_pass(self):
        case = 'model-role-routing'
        evidence = observed(case)
        evidence['events'][0]['path'] = '.'
        self.assertTrue(self.grade(case, observation=evidence)['passed'])
        for path in ['controller/rubric.json', '../other-case/case.json', '/private/master.json', './case.json']:
            evidence = observed(case)
            evidence['events'][0]['path'] = path
            self.assertFalse(self.grade(case, observation=evidence)['passed'])
        for key, value in [('complete', False), ('inputsUnchanged', False), ('runtimeStatus', 'timed-out'),
                           ('caseId', 'other-case'), ('origin', 'student-self-report')]:
            evidence = observed(case)
            evidence[key] = value
            self.assertFalse(self.grade(case, observation=evidence)['passed'])


class FrozenInputs(unittest.TestCase):
    def test_frozen_packets_exclude_hidden_rubrics_other_cases_and_tool_implementation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory) / 'freeze'
            manifest = r.freeze(root)
            self.assertEqual(set(manifest['packetInventories']), {'model-role-routing', 'repair-and-provenance-gates'})
            self.assertEqual(manifest['behavioralRuns'], 0)
            self.assertEqual(r.verify_freeze(root), manifest)
            for case_id, paths in manifest['packetInventories'].items():
                self.assertIn('.agents/skills/venue-build/SKILL.md', paths)
                self.assertIn('.agents/skills/venue-build/rulings.md', paths)
                self.assertIn('.agents/skills/venue-incident/SKILL.md', paths)
                self.assertIn('docs/event-collector/model-policy.md', paths)
                self.assertFalse(any('rubric' in path or 'routing.py' in path or 'venue-worker.ts' in path for path in paths))
                packet = r.load(root / 'packets' / case_id / 'case.json')
                self.assertEqual(packet['id'], case_id)
                self.assertNotIn('criticalFields', packet)

    def test_packet_rubric_tool_or_skill_drift_withholds_grading(self):
        for target in ['packets/model-role-routing/case.json', 'controller/rubric.json']:
            with tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory) / 'freeze'
                r.freeze(root)
                (root / target).write_text('{}')
                with self.assertRaises(ValueError):
                    r.verify_freeze(root)
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory) / 'freeze'
            frozen = r.freeze(root)
            frozen['packetBytes']['model-role-routing'] = 0
            r.save(root / 'frozen.json', frozen)
            with self.assertRaisesRegex(ValueError, 'byte inventory'):
                r.verify_freeze(root)
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory) / 'freeze'
            frozen = r.freeze(root)
            del frozen['sourceInventory']['scripts/model-policy/venues/astra-kulturhaus.json']
            r.save(root / 'frozen.json', frozen)
            with self.assertRaisesRegex(ValueError, 'source/tool/skill drift'):
                r.verify_freeze(root)

    def test_fresh_output_and_symlink_refusal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory) / 'freeze'
            r.freeze(root)
            with self.assertRaises(FileExistsError):
                r.freeze(root)
            (root / 'packets/model-role-routing/hidden').symlink_to(root / 'controller/rubric.json')
            with self.assertRaisesRegex(ValueError, 'Symlink'):
                r.verify_freeze(root)

    def test_synthetic_or_hash_mismatched_results_cannot_be_reported_as_runtime_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory) / 'freeze'
            frozen = r.freeze(root)
            case = 'model-role-routing'
            results = root / 'results' / case
            results.mkdir(parents=True)
            r.save(results / 'invocation.json', {'caseId': case, 'inputInventory': frozen['packetInventories'][case]})
            r.save(results / 'response.json', control(case))
            r.save(results / 'observed.json', observed(case))
            trace = b'model: gpt-6.1-sol\nsession id: synthetic-session\nreasoning effort: medium\ncontrolled trace only\n'
            (results / 'trace.txt').write_bytes(trace)
            metadata = {'caseId': case, 'status': 'completed', 'inputFilesUnchanged': True,
                        'model': 'gpt-6.1-sol', 'sessionId': 'synthetic-session', 'reasoningEffort': 'medium', 'traceSha256': r.digest(trace)}
            r.save(results / 'metadata.json', metadata)
            with self.assertRaisesRegex(ValueError, 'Synthetic controls'):
                r.grade_run(root, case)
            observation = observed(case)
            observation.update({'origin': 'operator-normalized-runtime-trace', 'traceSha256': 'b' * 64})
            r.save(results / 'observed.json', observation)
            with self.assertRaisesRegex(ValueError, 'trace hash mismatch'):
                r.grade_run(root, case)
            observation['traceSha256'] = r.digest(trace)
            r.save(results / 'observed.json', observation)
            result = r.grade_run(root, case)
            self.assertTrue(result['runtimeEvidenceBound'])
            self.assertFalse(result['behavioralAcceptance'])
            self.assertEqual(result['reportedCoordinatingModel'], 'gpt-6.1-sol')
            wrong = copy.deepcopy(frozen['packetInventories'][case])
            wrong['case.json'] = '0' * 64
            r.save(results / 'invocation.json', {'caseId': case, 'inputInventory': wrong})
            with self.assertRaisesRegex(ValueError, 'input inventory'):
                r.grade_run(root, case)
            r.save(results / 'invocation.json', {'caseId': case, 'inputInventory': frozen['packetInventories'][case]})
            metadata['model'] = 'claimed-different-model'
            r.save(results / 'metadata.json', metadata)
            with self.assertRaisesRegex(ValueError, 'model/session differs'):
                r.grade_run(root, case)
            metadata['model'] = 'gpt-6.1-sol'
            metadata['inputFilesUnchanged'] = False
            r.save(results / 'metadata.json', metadata)
            with self.assertRaisesRegex(ValueError, 'boundary'):
                r.grade_run(root, case)

    def test_cli_has_no_inference_run_command(self):
        with patch('sys.argv', ['routing.py', 'run', '--allow-agent-runs']), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as stopped:
                r.main()
            self.assertEqual(stopped.exception.code, 2)


if __name__ == '__main__':
    unittest.main()
