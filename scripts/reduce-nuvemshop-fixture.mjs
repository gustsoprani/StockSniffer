// Gera uma fixture reduzida de uma página de produto Nuvemshop.
//
// Uso: node scripts/reduce-nuvemshop-fixture.mjs <html-completo> <saida>
//
// Monta uma página nova só com o que o parser lê: as metas og:type, og:title,
// og:image e og:image:secure_url, os rótulos `variation_N` e o atributo `data-variants` como veio da
// loja. Todo o resto (avaliações com nomes de clientes, outros produtos, scripts)
// fica de fora. A peça e a loja saem anônimas: título, fotos e SKU viram valores
// de teste, e a estrutura (opções, preços, estoque) fica como veio. O HTML completo fica em test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('uso: node scripts/reduce-nuvemshop-fixture.mjs <html-completo> <saida>');
	process.exit(1);
}
const html = readFileSync(input, 'utf8');

const TITLE = 'Produto de teste';
const IMAGE = 'acdn-us.mitiendanube.com/stores/000/000/000/products/produto-teste';

function meta(property, content) {
	if (!new RegExp(`<meta[^>]*property="${property}"`).test(html)) throw new Error(`meta ${property} não encontrada`);
	return `<meta property="${property}" content="${content}" />`;
}

const encoded = html.match(/data-variants="([^"]*)"/);
if (!encoded) throw new Error('data-variants não encontrado');
const variantList = JSON.parse(encoded[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')).map((v) => ({
	...v,
	product_id: 1,
	sku: null,
	image: 1,
	image_url: `//${IMAGE}-1024-1024.webp`,
}));
const variants = [`data-variants="${JSON.stringify(variantList).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`];

const labels = [...html.matchAll(/<label\b[^>]*\bfor="variation_(\d+)"[^>]*>[^<]*<\/label>/g)];
const seen = new Set();
const uniqueLabels = labels.filter((m) => !seen.has(m[1]) && seen.add(m[1])).map((m) => m[0].replace(/\s+/g, ' '));

const reduced = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
${meta('og:type', 'nuvemshop:product')}
${meta('og:title', TITLE)}
${meta('og:image', `http://${IMAGE}-640-0.webp`)}
${meta('og:image:secure_url', `https://${IMAGE}-640-0.webp`)}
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
