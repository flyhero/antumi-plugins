import { describe, expect, it } from 'vitest'
import { serverAddress } from './server-address.js'

const address = (input: string, allowHttp = false) => serverAddress(input, allowHttp, 'en')

describe('the server address', () => {
  it('keeps the port and a deployment path, without a trailing slash', () => {
    expect(address(' http://localhost:8888/ ')).toBe('http://localhost:8888')
    expect(address('https://home.example.com/hindsight//')).toBe('https://home.example.com/hindsight')
  })

  it('takes plain http on this computer and on intranet addresses only', () => {
    for (const local of ['http://127.0.0.1:8888', 'http://[::1]:8888', 'http://10.0.3.7', 'http://172.16.0.5:8888', 'http://172.31.255.1', 'http://192.168.1.10:8888', 'http://169.254.10.1']) expect(address(local)).toBe(local)
    for (const refused of ['http://hindsight.example.com', 'http://8.8.8.8:8888', 'http://172.32.0.1', 'http://192.169.1.1', 'http://192.168.1.10.example.com', 'http://nas:8888']) {
      expect(() => address(refused)).toThrow('Connection security')
      expect(address(refused, true)).toBe(refused)
    }
  })

  it('takes nothing but an http address, with no credentials, query or fragment', () => {
    for (const bad of ['localhost:8888', 'ftp://192.168.1.10', 'not an address', 'https://me:secret@hindsight.example.com', 'https://hindsight.example.com/?key=1', 'https://hindsight.example.com/#a']) {
      expect(() => address(bad, true)).toThrow('full server address')
    }
  })
})
