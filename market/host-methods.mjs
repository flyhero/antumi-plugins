// What a plugin may ask of Antumi, copied from the main repository's protocol, which is the source of
// truth: HOST_METHODS from `pluginHostMethods` in packages/protocol/src/plugin-host.ts,
// plugin-host-records.ts, plugin-views.ts and plugin-page-badges.ts (each method's `scope`), EVENT_SCOPES from `PLUGIN_EVENT_SCOPES` in
// packages/protocol/src/plugin-events.ts. null: no scope is needed (but core still serves nothing to
// a plugin with no `access` at all).
//
// To refresh after the protocol changes: in the main repository, run a tsx script that imports
// pluginHostMethods and PLUGIN_EVENT_SCOPES from packages/protocol/src/index and prints one
// `'method': 'scope'` line per entry, then paste the lines below. `ANTUMI_REPO=<path to the main
// repository> npm test` checks this file against the protocol and says what is missing or wrong.

export const HOST_METHODS = {
  'storage.get': null,
  'storage.set': null,
  'storage.delete': null,
  'storage.keys': null,
  'tasks.list': 'tasks:read',
  'tasks.get': 'tasks:read',
  'tasks.create': 'tasks:write',
  'tasks.start': 'tasks:write',
  'tasks.complete': 'tasks:write',
  'tasks.update': 'tasks:edit',
  'conversations.list': 'conversations:read',
  'conversations.get': 'conversations:read',
  'conversations.items': 'conversations:content',
  'conversations.create': 'conversations:send',
  'conversations.send': 'conversations:send',
  'conversations.setModel': 'conversations:send',
  'conversations.handoff': 'conversations:send',
  'conversations.archive': 'conversations:manage',
  'conversations.rename': 'conversations:manage',
  'conversations.interrupt': 'conversations:manage',
  'workspace.changes': 'workspace:read',
  'workspace.diff': 'workspace:read',
  'workspace.pullRequest': 'workspace:read',
  'pullRequests.get': 'pullRequests:read',
  'pullRequests.checks': 'pullRequests:read',
  'pullRequests.reviews': 'pullRequests:read',
  'pullRequests.comments': 'pullRequests:read',
  'sources.inbox': 'sources:read',
  'sources.item': 'sources:read',
  'agents.list': 'agents:read',
  'agents.models': 'agents:read',
  'usage.summary': 'usage:read',
  'routines.run': 'routines:run',
  'model.ask': 'model:quick',
  'notify': 'notify',
  'ui.refresh': null,
  'ui.setBadge': null,
  'ui.clearBadge': null,
  'ui.setPageBadge': null,
  'ui.clearPageBadge': null,
  'chat.card': 'conversations:send'
}

export const EVENT_SCOPES = {
  'task.created': 'tasks:read',
  'task.deleted': 'tasks:read',
  'task.statusChanged': 'tasks:read',
  'conversation.created': 'conversations:read',
  'conversation.archived': 'conversations:read',
  'turn.ended': 'conversations:read',
  'request.waiting': 'conversations:read',
  'pullRequest.changed': 'workspace:read',
  'source.itemArrived': 'sources:read',
  'source.commentArrived': 'sources:read',
  'quota.alert': 'usage:read',
  'plugin.installed': null,
  'plugin.updated': null,
  'plugin.uninstalling': null
}
