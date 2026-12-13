// Gera uma fixture reduzida de uma página de produto Nuvemshop.
//
// Uso: node scripts/reduce-nuvemshop-fixture.mjs <html-completo> <saida>
//
// Monta uma página nova só com o que o parser lê: as metas og:type, og:title,
// og:image e og:image:secure_url, os rótulos `variation_N` e o atributo `data-variants` como veio da
// loja. Todo o resto (avaliações com nomes de clientes, outros produtos, scripts)
// fica de fora. O HTML completo fica em test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('uso: node scripts/reduce-nuvemshop-fixture.mjs <html-completo> <saida>');
	process.exit(1);
}
const html = readFileSync(input, 'utf8');

function meta(property) {
	const tag = html.match(new RegExp(`<meta[^>]*property="${property}"[^>]*>`));
	if (!tag) throw new Error(`meta ${property} não encontrada`);
	return tag[0];
}

const variants = html.match(/data-variants="[^"]*"/);
if (!variants) throw new Error('data-variants não encontrado');

const labels = [...html.matchAll(/<label\b[^>]*\bfor="variation_(\d+)"[^>]*>[^<]*<\/label>/g)];
const seen = new Set();
const uniqueLabels = labels.filter((m) => !seen.has(m[1]) && seen.add(m[1])).map((m) => m[0].replace(/\s+/g, ' '));

const reduced = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
${meta('og:type')}
${meta('og:title')}
${meta('og:image')}
${meta('og:image:secure_url')}
</head>
<body>
<form class="js-product-form" ${variants[0]}>
${uniqueLabels.join('\n')}
</form>
</body>
</html>
`;

if (/review|avalia/i.test(reduced)) throw new Error('a fixture reduzida ainda tem trecho de avaliação');
writeFileSync(output, reduced);
console.log(`${output}: ${reduced.length} bytes (de ${html.length})`);
