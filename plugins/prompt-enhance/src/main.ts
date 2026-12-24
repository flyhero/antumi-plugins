import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { enhance } from './enhance.js'

runPlugin({ manifest, commands: { enhance } })
