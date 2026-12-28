// Gera uma fixture reduzida de uma página de produto Nuvemshop.
//
// Uso: node scripts/reduce-nuvemshop-fixture.mjs <html-completo> <saida>
//
// Monta uma página nova só com o que o parser lê: as metas og:type, og:title,
// og:image e og:image:secure_url, os rótulos `variation_N` e o atributo
// `data-variants` (do produto e, se houver, da primeira vitrine antes dele).
// Todo o resto (avaliações com nomes de clientes, outros produtos, scripts) fica
// de fora. A peça e a loja saem anônimas: título, fotos e SKU viram valores de
// teste, ids e preços viram fictícios (fixture-rules.mjs), e a estrutura
// (opções, disponibilidade, estoque) fica como veio. O HTML completo fica em
// test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';
import { sealFixture } from './fixture-rules.mjs';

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

// O produto da página fica no bloco `js-product-detail` (sem ele, a página inteira).
// Se o tema mostra vitrines de outros produtos antes dele, a primeira vitrine vai
// junto, anônima, para a fixture reproduzir essa ordem.
const detail = /class="[^"]*\bjs-product-detail\b[^"]*"/.exec(html);
const productStart = detail ? detail.index : 0;
const productEnd = detail ? html.indexOf('js-product-container', detail.index + detail[0].length) : -1;
const product = html.slice(productStart, productEnd < 0 ? html.length : productEnd);

function variantsAttr(chunk, productId) {
	const encoded = chunk.match(/data-variants="([^"]*)"/);
	if (!encoded) throw new Error('data-variants não encontrado');
	const list = JSON.parse(encoded[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')).map((v) => ({
		...v,
		product_id: productId,
		sku: null,
		image: productId,
		image_url: `//${IMAGE}-${productId}-1024-1024.webp`,
	}));
	return `data-variants="${JSON.stringify(list).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`;
}

function labelsOf(chunk) {
	const seen = new Set();
	return [...chunk.matchAll(/<label\b[^>]*\bfor="variation_(\d+)"[^>]*>[^<]*<\/label>/g)]
		.filter((m) => !seen.has(m[1]) && seen.add(m[1]))
		.map((m) => m[0].replace(/\s+/g, ' '))
		.join('\n');
}

let showcase = '';
const before = html.slice(0, productStart);
const showcaseStart = before.indexOf('data-variants="');
if (detail && showcaseStart >= 0) {
	const showcaseEnd = before.indexOf('js-product-container', showcaseStart);
	const chunk = before.slice(showcaseStart, showcaseEnd < 0 ? before.length : showcaseEnd);
	showcase = `<div class="js-item-product"><div class="js-product-container js-quickshop-container" ${variantsAttr(chunk, 2)}>
${labelsOf(chunk)}
</div></div>
`;
}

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
${showcase}<div class="js-product-detail js-product-container" ${variantsAttr(product, 1)}>
<form class="js-product-form">
${labelsOf(product)}
</form>
</div>
</body>
</html>
`;

if (/review|avalia/i.test(reduced)) throw new Error('a fixture reduzida ainda tem trecho de avaliação');
const sealed = sealFixture(reduced);
writeFileSync(output, sealed);
console.log(`${output}: ${sealed.length} bytes (de ${html.length})`);
