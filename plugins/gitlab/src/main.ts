import { runSourcePlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { gitlabProvider } from './gitlab-provider.js'

runSourcePlugin({ manifest, sources: [gitlabProvider()] })
