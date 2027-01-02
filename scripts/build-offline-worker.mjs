import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const output = 'dist'
const template = await readFile('src/offline/service-worker.js', 'utf8')
const files = [
  'index.html', 'favicon.ico', 'logo192.png', 'logo512.png', 'manifest.json', 'licenses/weather-icons.txt',
  ...(await readdir(join(output, 'assets'), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(output.length + 1)),
].sort()
const hash = createHash('sha256').update(template)
for (const file of files) hash.update(file).update(await readFile(join(output, file)))
const cacheName = `nibble-byte-shell-${hash.digest('hex').slice(0, 16)}`
await writeFile(join(output, 'service-worker.js'), template
  .replace('__CACHE_NAME__', cacheName)
  .replace('__PRECACHE_URLS__', JSON.stringify(files.map(file => `/${file}`))))
console.log(`Offline shell: ${files.length} assets, ${cacheName}`)
