// Gera uma fixture reduzida a partir do JSON público de um produto Shopify
// (`/products/<handle>.js`) ou de uma página de produto Shopify.
//
// Uso: node scripts/reduce-shopify-fixture.mjs <arquivo-bruto> <saida>
//
// JSON: tira a descrição, as fotos extras e as tags, e mantém o que o parser
// lê. HTML: monta uma página só com os marcadores da plataforma (`Shopify.shop`
// e um link do cdn.shopify.com) e as metas og. O bruto fica em
// test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('uso: node scripts/reduce-shopify-fixture.mjs <arquivo-bruto> <saida>');
	process.exit(1);
}
const raw = readFileSync(input, 'utf8');

let reduced;
if (raw.trimStart().startsWith('{')) {
	const product = JSON.parse(raw);
	for (const key of ['description', 'images', 'media', 'tags', 'selling_plan_groups']) delete product[key];
	product.variants = product.variants.map(({ featured_image, featured_media, ...variant }) => variant);
	reduced = `${JSON.stringify(product, null, '\t')}\n`;
} else {
	const shop = raw.match(/Shopify\.shop\s*=\s*"[^"]*";?/);
	const cdn = raw.match(/<link[^>]*cdn\.shopify\.com[^>]*>/);
	if (!shop || !cdn) throw new Error('marcadores da Shopify não encontrados');
	const metas = [...raw.matchAll(/<meta[^>]*property="og:(?:type|title|site_name)"[^>]*>/g)].map((m) => m[0]);
	reduced = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
${metas.join('\n')}
${cdn[0]}
<script>var Shopify = Shopify || {}; ${shop[0]}</script>
</head>
<body></body>
</html>
`;
}

if (/review|avalia/i.test(reduced)) throw new Error('a fixture reduzida ainda tem trecho de avaliação');
writeFileSync(output, reduced);
console.log(`${output}: ${reduced.length} bytes (de ${raw.length})`);
