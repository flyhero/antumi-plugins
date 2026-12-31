# Antumi Plugins

Official Antumi plugins, with independent versions and installable ZIPs.

- Plugins live in `plugins/<slug>`; organize by identity, not capability type.
- Keep package names, plugin IDs and source IDs stable. All plugins here are task sources, except `office-viewer` and `pdf-viewer`, which show files in the files panel and have no backend, `mem0` and `hindsight`, memory stores, and `prompt-enhance`, which rewrites the message in the input; the SDK also offers pages, views, commands, events, tools and more (docs/PLUGINS.md in flyhero/antumi). Declare only what a plugin uses.
- Common build and release scripts live in `scripts/`; use the root npm lockfile and `npm ci`.
- The SDK is `@antumi/plugin-sdk` from npm; each plugin names its version range, and plugins may use different SDK versions.
- Settings belong in each manifest. Pass AbortSignal through network requests; stdout is for SDK communication, logs go to stderr. Never log credentials.
- Run `npm run check` before committing. Every release validates its package, manifest and `<slug>-v<version>` tag.
- Commit as `flyhero <qfwang666@163.com>`. Use conventional commits with a body explaining behavior changes.
- Do not publish release tags unless the user asks. Keep old repositories and imported history intact.
- `market/` is the plugin market's index and scanner. Third-party plugins stay in their own repositories; only their index entry lands here.
