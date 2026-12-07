"""Held-out routing packets, frozen provenance and independent grading."""
import argparse
import json
import pathlib
import platform
import sys
import routing
import routing_execute as runner

SUITE = routing.HERE / 'routing-held-out-cases.json'
RUBRIC = routing.HERE / 'routing-held-out-rubric.json'
PLAN = routing.HERE / 'routing-held-out-plan.json'
REVIEW_CONTRACT = routing.HERE / 'routing-held-out-reviewer.md'
OPERATION = 'held-out-routing-decision-evaluation'
HANDOFF_FIELDS = {'capabilityGap', 'handoffOwner', 'handoffAction'}
DECISION_FIELDS = routing.DECISION_FIELDS | HANDOFF_FIELDS


def selected_cases():
    return routing.selected_cases(SUITE, RUBRIC)


def grade(case_id, artifact, observation, allowed_paths, *, rubric_path=RUBRIC):
    result = routing.grade(case_id, artifact, observation, allowed_paths,
                           rubric_path=rubric_path, decision_fields=DECISION_FIELDS)
    result['packetResults'] = {}
    for check in result['checks']:
        packet, _, field = check['id'].partition(':')
        if field not in DECISION_FIELDS - {'id'}:
            continue
        packet_result = result['packetResults'].setdefault(packet, {'routingPassed': True, 'handoffPassed': True})
        dimension = 'handoffPassed' if field in HANDOFF_FIELDS else 'routingPassed'
        packet_result[dimension] &= check['passed']
    return result


def source_inventory():
    return routing.source_inventory((SUITE, RUBRIC, PLAN, REVIEW_CONTRACT, pathlib.Path(__file__).resolve()))


def python_identity():
    executable = pathlib.Path(sys.executable).resolve()
    return {'version': platform.python_version(), 'binarySha256': runner.file_digest(executable)}


def source_commit():
    commit = runner.git('rev-parse', 'HEAD')
    runner.require(not runner.git('status', '--porcelain'), 'Held-out provenance requires a clean source commit')
    return commit


def verify_inputs(root, frozen, cases):
    inventory = frozen['sourceInventory']
    runner.require(frozen.get('sourceCommit') == source_commit(), 'Use exact held-out source commit')
    expected_controller = {name: inventory[path.relative_to(routing.REPO).as_posix()]
                           for name, path in [('rubric.json', RUBRIC), ('reviewer-context.md', REVIEW_CONTRACT)]}
    runner.require(frozen['controllerInventory'] == expected_controller, 'Held-out controller differs from source')
    prefixes = tuple(skill.as_posix() + '/' for skill in routing.SKILLS)
    visible = {path: sha for path, sha in inventory.items() if path.startswith(prefixes)}
    for name in ('model-policy.md', 'venue-worker.md'):
        path = 'docs/event-collector/' + name
        visible[path] = inventory[path]
    visible['CONTEXT.md'] = routing.digest(routing.CONTEXT.encode())
    ids = {case['id'] for case in cases}
    runner.require(set(frozen['packetBytes']) == ids and routing.inventory(root / 'packets') == {
        f'{case["id"]}/{path}': sha
        for case in cases
        for path, sha in {**visible, 'case.json': routing.digest(
            (json.dumps(case, ensure_ascii=False, indent=2) + '\n').encode())}.items()
    }, 'Held-out packet bytes or inventory differ from source')


def verify_qualification(frozen, qualified, approval):
    runner.require(type(qualified.get('schemaVersion')) is int and qualified['schemaVersion'] == 1
                   and approval['sourceCommit'] == frozen['sourceCommit'] == qualified.get('sourceCommit')
                   and approval['planSha256'] == qualified.get('planSha256')
                   and qualified.get('python') == python_identity(),
                   'Held-out approval, freeze and qualification provenance differ')
    proofs = qualified.get('boundaries', {})
    runner.require(set(proofs) == set(frozen['packetInventories']), 'Held-out qualification case set differs')
    for case_id, files in frozen['packetInventories'].items():
        proof = proofs[case_id]
        runner.require(proof.get('exactStudentPacketInventory') == files
                       and type(proof.get('studentInputBytes')) is int
                       and proof['studentInputBytes'] == frozen['packetBytes'][case_id],
                       'Qualified student packet differs from held-out freeze')


def verify_result(root, case_root, invocation, metadata):
    capture = routing.load(case_root / 'capture.json')
    reservation = routing.load(case_root.parent / (case_root.name + '.dispatch-reservation.json'))
    runner.require(reservation == {**invocation, 'state': 'reserved-before-client-launch'}
                   and invocation.get('prompt') == runner.STUDENT_PROMPT,
                   'Held-out dispatch reservation differs from retained invocation')
    runner.require(capture.get('status') == 'completed' and capture.get('complete') is True
                   and capture.get('clientLaunched') is True and capture.get('processGroupLeaderExited') is True
                   and type(capture.get('exitCode')) is int and capture['exitCode'] == 0
                   and metadata.get('clientLaunched') is True,
                   'Held-out capture did not complete and clean up')
    for stream, name, cap in [('response', 'response.json', runner.RESPONSE_CAP),
                              ('trace', 'trace.txt', runner.TRACE_CAP)]:
        path = case_root / name
        size = path.stat().st_size
        runner.require(not path.is_symlink() and path.is_file() and 0 < size <= cap
                       and type(capture.get('bytes', {}).get(stream)) is int and capture['bytes'][stream] == size
                       and metadata.get(stream + 'Sha256') == runner.file_digest(path),
                       'Held-out response/trace bytes or hash differ from capture')
    execution = routing.load(root / 'execution.json')
    runner.require(execution.get('authorizationId') == invocation.get('authorizationId')
                   and metadata in execution.get('sessions', []),
                   'Held-out result differs from retained execution')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='mode', required=True)
    freeze = commands.add_parser('freeze', help='freeze exact inputs offline')
    freeze.add_argument('--output', type=pathlib.Path, required=True)
    verify = commands.add_parser('verify', help='verify the frozen inputs offline')
    verify.add_argument('--freeze', type=pathlib.Path, required=True)
    grade_command = commands.add_parser('grade', help='grade retained complete artifacts and operator observations')
    grade_command.add_argument('--freeze', type=pathlib.Path, required=True)
    grade_command.add_argument('--case', required=True)
    args = parser.parse_args()
    pack = sys.modules[__name__]
    runner.validate_plan(pack=pack)
    if args.mode == 'freeze':
        result = routing.freeze(runner.retained(args.output), pack=pack)
    elif args.mode == 'verify':
        result = routing.verify_freeze(runner.retained(args.freeze), pack=pack)
    else:
        result = routing.grade_run(runner.retained(args.freeze), args.case, pack=pack)
    print(json.dumps(result, indent=2))
    if args.mode == 'grade' and not result['passed']:
        raise SystemExit(2)


if __name__ == '__main__':
    main()
