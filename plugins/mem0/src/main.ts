import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { mem0Memory } from './mem0-memory.js'
import { mem0Tools } from './mem0-tools.js'

runPlugin({ manifest, memory: mem0Memory(fetch), tools: mem0Tools(fetch) })
