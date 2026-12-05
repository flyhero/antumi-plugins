import { runSourcePlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { cnbSource } from './cnb-source.js'

runSourcePlugin({ manifest, sources: [cnbSource()] })
