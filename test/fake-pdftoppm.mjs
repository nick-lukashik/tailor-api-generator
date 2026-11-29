#!/usr/bin/env node
// A stand-in for poppler's pdftoppm in tests: writes a 1×1 PNG to `<last argument>.png`.
import { writeFileSync } from 'node:fs'

const out = process.argv.at(-1)
writeFileSync(
    `${out}.png`,
    Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
    ),
)
