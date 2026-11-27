// `pnpm contracts:pull [service...]`: the snapshot of each upstream's OpenAPI document in
// contracts/<service>.openapi.json and its types in src/contracts/<service>.d.ts (D-180).
// The document comes from $CONTRACT_<SERVICE>_URL (a URL or a file) or the sibling checkout
// ../tailor-api-<service>/openapi.json. Both files are committed; CI never needs a sibling.
// openapi-typescript needs the TypeScript 5 JS API, which TypeScript 7 (the project's compiler)
// no longer ships, so it runs pinned through `pnpm dlx`, as in tailor-web.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const UPSTREAMS = JSON.parse(readFileSync('package.json', 'utf8')).contracts ?? []
const asked = process.argv.slice(2).filter(arg => !arg.startsWith('-'))
const services = asked.length ? asked : UPSTREAMS

const read = async source => {
    if (/^https?:\/\//.test(source)) {
        const response = await fetch(source)
        if (!response.ok) throw new Error(`${source}: ${response.status}`)
        return response.text()
    }
    return readFileSync(source.replace(/^file:\/\//, ''), 'utf8')
}

mkdirSync('contracts', {
    recursive: true,
})
mkdirSync('src/contracts', {
    recursive: true,
})
for (const service of services) {
    const variable = `CONTRACT_${service.toUpperCase().replace(/-/g, '_')}_URL`
    const source = process.env[variable] || `../tailor-api-${service}/openapi.json`
    const snapshot = `contracts/${service}.openapi.json`
    writeFileSync(snapshot, `${JSON.stringify(JSON.parse(await read(source)), null, 2)}\n`)
    const output = `src/contracts/${service}.d.ts`
    console.log(`${source} -> ${snapshot}, ${output}`)
    const result = spawnSync(
        'pnpm',
        [
            '--package=openapi-typescript@7.13.0',
            '--package=typescript@5.9.3',
            'dlx',
            'openapi-typescript',
            snapshot,
            '--output',
            output,
        ],
        {
            stdio: 'inherit',
        },
    )
    if (result.status !== 0) process.exit(result.status ?? 1)
}
