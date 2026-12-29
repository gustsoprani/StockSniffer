// Gera uma fixture reduzida de uma página de produto da Loja Integrada.
//
// Uso: node scripts/reduce-lojaintegrada-fixture.mjs <html-completo> <saida>
//
// Monta uma página nova só com o que o parser lê: a meta generator, og:title e
// og:image, as variáveis do script (PRODUTO_ID, grades, produto_preco), os links
// `atributo-item` da grade e os blocos `acoes-produto` como vieram (inclusive os
// repetidos para o celular). A loja e a peça saem anônimas: título, foto, nome
// da grade, domínio, link, ids de produto e SKU viram valores de teste, os ids
// da grade e os preços viram fictícios (fixture-rules.mjs), e a disponibilidade
// fica como veio. Avaliações, outros produtos e o resto dos scripts ficam de
// fora. O HTML completo fica em test/fixtures/raw/, que o Git ignora.

import { readFileSync, writeFileSync } from 'node:fs';
import { sealFixture } from './fixture-rules.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
	console.error('uso: node scripts/reduce-lojaintegrada-fixture.mjs <html-completo> <saida>');
	process.exit(1);
}
const html = readFileSync(input, 'utf8');

function required(regex, what) {
	const match = regex.exec(html);
	if (!match) throw new Error(`${what} não encontrado`);
	return match;
}

function balancedDiv(start) {
	const tags = /<div\b|<\/div>/g;
	tags.lastIndex = start;
	let depth = 0;
	let m;
	while ((m = tags.exec(html))) {
		depth += m[0] === '</div>' ? -1 : 1;
		if (depth === 0) return html.slice(start, m.index + m[0].length);
	}
	throw new Error(`<div> sem fechamento a partir da posição ${start}`);
}

required(/<meta name="generator" content="Loja Integrada"/, 'meta generator');
const pageUrl = new URL(required(/<meta property="og:url" content="([^"]+)"/, 'og:url')[1]);
const origin = pageUrl.origin;
const sku = required(/class="acoes-produto[^"]*\bSKU-(\d+)\b/, 'SKU')[1];
const grades = required(/var grades\s*=\s*(\[[^\]]*\]|undefined);/, 'var grades')[1];
const price = required(/var produto_preco\s*=\s*([\d.]+);/, 'var produto_preco')[1];

// Ids de produto (um por variação) viram 1, 2, 3...
const productIds = new Map();
const anonymize = (text) =>
	text
		.replaceAll(`${origin}${pageUrl.pathname}`, 'https://loja.example/produto-teste')
		.replaceAll(origin, 'https://loja.example')
		.replaceAll(sku, '1')
		.replace(/data-produto-id="(\d+)"/g, (_, id) => {
			if (!productIds.has(id)) productIds.set(id, productIds.size + 1);
			return `data-produto-id="${productIds.get(id)}"`;
		})
		.replace(/\/produto\/\d+\//g, '/produto/1/')
		.replace(/\s+/g, ' ');

const seen = new Set();
const anchors = [...html.matchAll(/<a\b[^>]*\bclass="atributo-item"[^>]*>/g)]
	.filter((m) => {
		const id = /data-variacao-id="(\d+)"/.exec(m[0])?.[1];
		return id && !seen.has(id) && seen.add(id);
	})
	.map((m) => `<li>${m[0].replace(/data-grade-nome="[^"]*"/, 'data-grade-nome="TAMANHO"')}</a></li>`);

const blocks = [...html.matchAll(/<div class="acoes-produto\b[^"]*" data-produto-id="\d+" data-variacao-id="\d*">/g)].map((m) =>
	anonymize(balancedDiv(m.index)),
);

const reduced = `<!DOCTYPE html>
<html lang="pt-br">
<head>
<meta charset="utf-8">
<meta name="generator" content="Loja Integrada" />
<meta property="og:title" content="Produto de teste" />
<meta property="og:image" content="https://cdn.awsli.com.br/800x800/000/000/produto/1/produto-teste.png" />
</head>
<body>
<div class="atributos"><ul>
${anchors.join('\n')}
</ul></div>
${blocks.join('\n')}
<script type="text/javascript">
var PRODUTO_ID = '1';
var grades = ${grades};
var produto_preco = ${price};
</script>
</body>
</html>
`;

if (/review|avalia/i.test(reduced)) throw new Error('a fixture reduzida ainda tem trecho de avaliação');
if (reduced.includes(pageUrl.hostname)) throw new Error('a fixture reduzida ainda tem o domínio da loja');
if (reduced.includes(pageUrl.pathname)) throw new Error('a fixture reduzida ainda tem o link da peça');
const sealed = sealFixture(reduced);
writeFileSync(output, sealed);
console.log(`${output}: ${sealed.length} bytes (de ${html.length})`);
