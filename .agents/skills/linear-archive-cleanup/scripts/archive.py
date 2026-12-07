#!/usr/bin/env python3
"""Plan and verify reversible archives for Raus in Berlin issues."""
import argparse
import json
import os
import re
import stat
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

API_URL = 'https://api.linear.app/graphql'
WORKSPACE = '7af99a72-0520-4fc4-a3e9-ed59d30e3071'
PROJECT = 'bbd14c66-04c1-424a-932e-b66080bae55d'
DEFAULT_KEY = Path.home() / '.config/linear-archive/api-key'

ISSUE_QUERY = """
query Issue($id: String!) {
  issue(id: $id) {
    id identifier archivedAt trashed updatedAt url title description
    state { type } project { id } cycle { id }
    children(first: 1, includeArchived: true) { nodes { id } }
  }
}
"""
ARCHIVE_MUTATION = """
mutation Archive($id: String!) {
  issueArchive(id: $id, trash: false) { success }
}
"""


def read_key(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW)) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError('Key file must be private and owned by the current user')
        token = stream.read(256).strip()
    if not re.fullmatch(r'lin_api_[A-Za-z0-9]+', token):
        raise ValueError('Key file does not contain a Linear personal API key')
    return token


class Linear:
    def __init__(self, token):
        self.token = token

    def call(self, query, **variables):
        request = Request(
            API_URL,
            data=json.dumps({'query': query, 'variables': variables}).encode(),
            headers={'Authorization': self.token, 'Content-Type': 'application/json'},
        )
        with urlopen(request, timeout=20) as response:
            payload = json.load(response)
        if payload.get('errors') or not payload.get('data'):
            raise ValueError('Linear rejected the GraphQL request. Verify scope, permissions and current issue state.')
        return payload['data']

    def issue(self, identifier):
        result = self.call(ISSUE_QUERY, id=identifier)['issue']
        if result is None:
            raise ValueError(f'Issue unavailable: {identifier}')
        return result


def eligible(issue):
    return (
        issue['archivedAt'] is None
        and not issue['trashed']
        and issue['cycle'] is None
        and issue['state']['type'] == 'completed'
        and (issue['project'] or {}).get('id') == PROJECT
        and not issue['children']['nodes']
    )


def plan(client, identifiers):
    candidates = []
    for identifier in identifiers:
        issue = client.issue(identifier)
        if issue['identifier'] != identifier or not eligible(issue):
            raise ValueError(f'Issue does not qualify: {identifier}')
        candidates.append({
            key: issue[key] for key in ('id', 'identifier', 'updatedAt', 'url', 'title')
        })
    return {'workspace': WORKSPACE, 'project': PROJECT, 'issues': candidates}


def apply(client, saved_plan, identifiers):
    if (saved_plan.get('workspace'), saved_plan.get('project')) != (WORKSPACE, PROJECT):
        raise ValueError('Plan belongs to a different workspace or project')
    candidates = {item['identifier']: item for item in saved_plan['issues']}
    if any(identifier not in candidates for identifier in identifiers):
        raise ValueError('Every selected issue must appear in the plan')

    for identifier in identifiers:
        candidate = candidates[identifier]
        before = client.issue(candidate['id'])
        if (
            before['identifier'] != identifier
            or before['updatedAt'] != candidate['updatedAt']
            or not eligible(before)
        ):
            raise ValueError(f'Issue changed or became ineligible: {identifier}')
        result = client.call(ARCHIVE_MUTATION, id=before['id'])['issueArchive']
        if not result['success']:
            raise ValueError(f'Archive was not confirmed: {identifier}')
        after = client.issue(before['id'])
        preserved = ('id', 'identifier', 'url', 'title', 'description', 'project', 'state')
        if not after['archivedAt'] or after['trashed'] or any(after[key] != before[key] for key in preserved):
            raise ValueError(f'Archive read-back did not match: {identifier}')
        print(json.dumps({key: after[key] for key in ('identifier', 'archivedAt', 'url')}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--key-file', type=Path, default=DEFAULT_KEY)
    commands = parser.add_subparsers(dest='command', required=True)
    plan_command = commands.add_parser('plan', help='Validate issue IDs and print a read-only plan')
    plan_command.add_argument('issues', nargs='+')
    apply_command = commands.add_parser('apply', help='Archive explicitly selected issues from a plan')
    apply_command.add_argument('--plan', type=Path, required=True)
    apply_command.add_argument('issues', nargs='+')
    args = parser.parse_args()
    identifiers = [value.upper() for value in args.issues]
    if len(set(identifiers)) != len(identifiers) or any(not re.fullmatch(r'BLE-[1-9][0-9]*', value) for value in identifiers):
        parser.error('Provide unique BLE issue identifiers')

    try:
        client = Linear(read_key(args.key_file))
        if client.call('{ organization { id } }')['organization']['id'] != WORKSPACE:
            raise ValueError('Key belongs to a different workspace')
        if args.command == 'plan':
            print(json.dumps(plan(client, identifiers), indent=2))
        else:
            apply(client, json.loads(args.plan.read_text()), identifiers)
    except HTTPError as error:
        print(f'Linear returned HTTP {error.code}. Check state before retrying.', file=sys.stderr)
        return 1
    except (FileNotFoundError, PermissionError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, URLError):
        print('Linear request could not be confirmed. Check issue state before retrying.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
