import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { hindsightMemory } from './hindsight-memory.js'
import { hindsightTools } from './hindsight-tools.js'

runPlugin({ manifest, memory: hindsightMemory(fetch), tools: hindsightTools(fetch) })
