// Troca nomes reais (peças, lojas, domínios) por valores de teste em fixtures e
// testes, e confere que nenhum sobrou. Nas fixtures, troca também ids, preços,
// datas e SKU (fixture-rules.mjs).
//
// Uso: node scripts/anonymize-fixture.mjs <mapa.json> <arquivo>...
//
// O mapa é um objeto { "nome real": "valor de teste" } e fica fora do Git (em
// test/fixtures/raw/), para os nomes reais não entrarem no repositório. As
// trocas vão do texto mais longo para o mais curto, para "Loja X Kids" ser
// trocado antes de "Loja X". Nos HTML, as descrições (JSON-LD e metas) viram um
// texto fixo, porque repetem o nome e a marca da peça.

import { readFileSync, writeFileSync } from 'node:fs';
import { sealFixture } from './fixture-rules.mjs';

const [mapFile, ...files] = process.argv.slice(2);
if (!mapFile || files.length === 0) {
	console.error('uso: node scripts/anonymize-fixture.mjs <mapa.json> <arquivo>...');
	process.exit(1);
}
const map = Object.entries(JSON.parse(readFileSync(mapFile, 'utf8'))).sort(([a], [b]) => b.length - a.length);

let failed = false;
for (const file of files) {
	let text = readFileSync(file, 'utf8');
	const before = text;
	if (file.endsWith('.html')) {
		text = text
			.replace(/("description"\s*:\s*)"(?:[^"\\]|\\.)*"/g, '$1"Descrição de teste."')
			.replace(
				/(<meta[^>]*(?:name|property)="(?:description|og:description|twitter:description)"[^>]*content=")[^"]*"/g,
				'$1Descrição de teste."',
			);
	}
	for (const [real, fake] of map) text = text.replaceAll(real, fake);
	if (/fixtures[\\/][^\\/]+$/.test(file)) text = sealFixture(text);
	const left = map.filter(([real]) => text.toLowerCase().includes(real.toLowerCase())).map(([real]) => real);
	if (left.length > 0) {
		console.error(`${file}: ainda tem ${left.length} nome(s) do mapa (diferença de maiúsculas?)`);
		failed = true;
	}
	if (text !== before) writeFileSync(file, text);
	console.log(`${file}: ${text === before ? 'sem mudança' : 'anonimizado'}`);
}
process.exit(failed ? 1 : 0);
