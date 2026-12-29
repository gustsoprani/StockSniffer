// Gera uma fixture reduzida a partir do JSON público de um produto Shopify
// (`/products/<handle>.js`) ou de uma página de produto Shopify.
//
// Uso: node scripts/reduce-shopify-fixture.mjs <arquivo-bruto> <saida>
//
// JSON: tira a descrição, as fotos extras e as tags, troca título, link, SKU e
// foto por valores de teste, e mantém a estrutura que o parser lê. HTML: monta
// uma página só com os marcadores da plataforma (`Shopify.shop` e um link do
// cdn.shopify.com), a moeda (`Shopify.currency`) e as metas og, com loja e peça
// anônimas. Ids, preços e datas viram valores fictícios (fixture-rules.mjs). O
// bruto fica em test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';
import { sealFixture } from './fixture-rules.mjs';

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
	const title = 'PRODUTO DE TESTE';
	const original = product.title;
	Object.assign(product, {
		id: 1,
		title,
		handle: 'produto-teste',
		url: '/products/produto-teste',
		vendor: 'Loja Shopify',
		featured_image: '//cdn.shopify.com/s/files/1/0000/0000/0000/files/produto-teste.jpg',
	});
	product.variants = product.variants.map(({ featured_image, featured_media, ...variant }) => ({
		...variant,
		name: variant.name.replace(original, title),
		sku: null,
		barcode: null,
	}));
	reduced = `${JSON.stringify(product, null, '\t')}\n`;
} else {
	if (!/Shopify\.shop\s*=/.test(raw) || !/cdn\.shopify\.com/.test(raw)) throw new Error('marcadores da Shopify não encontrados');
	const currency = /Shopify\.currency\s*=\s*\{[^}]*\}/.exec(raw);
	if (!currency) throw new Error('Shopify.currency não encontrado');
	const shop = ['Shopify.shop = "loja-teste.myshopify.com";', `${currency[0]};`];
	const cdn = [
		'<link href="//cdn.shopify.com/s/files/1/0000/0000/0000/t/1/assets/base.css" rel="stylesheet" type="text/css" media="all" />',
	];
	const metas = [
		'<meta property="og:site_name" content="Loja Shopify">',
		'<meta property="og:title" content="Produto de teste">',
		'<meta property="og:type" content="product">',
	];
	reduced = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
${metas.join('\n')}
${cdn[0]}
<script>var Shopify = Shopify || {}; ${shop.join(' ')}</script>
</head>
<body></body>
</html>
`;
}

if (/review|avalia/i.test(reduced)) throw new Error('a fixture reduzida ainda tem trecho de avaliação');
const sealed = sealFixture(reduced);
writeFileSync(output, sealed);
console.log(`${output}: ${sealed.length} bytes (de ${raw.length})`);
