/**
 * Módulo da plataforma Loja Integrada. Tudo está no HTML do servidor:
 *
 * - plataforma: `<meta name="generator" content="Loja Integrada">`;
 * - página de produto: o script da página define `var PRODUTO_ID`, `var grades`
 *   (uma grade por opção, como tamanho ou cor) e `var produto_preco`, o preço
 *   atual (com a promoção, quando há);
 * - tamanhos: um link `atributo-item` por valor da grade, com `data-variacao-id`
 *   e o rótulo em `data-variacao-nome`, na ordem da loja. Esse id é o da opção
 *   ("38"), o mesmo em todas as peças da loja;
 * - cada tamanho tem um bloco `acoes-produto` com o mesmo `data-variacao-id` e a
 *   classe `disponivel` ou `indisponivel`. O `data-produto-id` dele é só daquele
 *   tamanho daquela peça, e é ele que vira o `variantId`. Quando dá para comprar, o bloco traz
 *   o preço (`data-sell-price`, em reais com ponto), o "De" (`<s class="preco-venda">`)
 *   e o Pix ("ou R$ X via Pix"). O tema repete os blocos para o celular; vale o primeiro;
 * - o bloco do produto (`data-variacao-id=""`) traz os preços do produto. Com
 *   tudo esgotado, ele mostra o "Avise-me" no lugar dos preços;
 * - título: `og:title`; foto: `og:image`.
 *
 * Peça sem grade (`var grades = undefined`, como um boné) vira tamanho único, com
 * a disponibilidade do bloco do produto.
 *
 * A página não mostra a quantidade em estoque, então o alerta de estoque baixo
 * não vale nessas lojas. Produto com mais de uma grade (cor e tamanho) dá
 * ParseError: o estoque de um tamanho dependeria da cor.
 */
import { decodeEntities, metaContent, ogImageUrl, readBalancedDiv } from '../lib/html';
import { parseBrl } from '../lib/money';
import { ONE_SIZE_LABEL } from '../lib/size-label';
import { pathProductKey } from '../lib/url';
import { ParseError, type ProductSnapshot, type SizeState, type StoreAdapter } from './types';

interface Prices {
	priceCents?: number;
	listPriceCents?: number;
	pixPriceCents?: number;
}

interface Block {
	/** `data-produto-id`: o id deste tamanho nesta peça, ou o da peça no bloco do produto. */
	productId: string;
	available: boolean;
	prices: Prices;
}

const GENERATOR = 'Loja Integrada';
const PRODUCT_ID = /\bvar PRODUTO_ID\s*=/;
const BLOCK_TAG = /<div class="acoes-produto\b([^"]*)" data-produto-id="(\d+)" data-variacao-id="(\d*)">/g;
const BRL = String.raw`R\$\s*[\d.]+,\d{2}`;
const LIST_PRICE = new RegExp(String.raw`<s class="preco-venda[^"]*">\s*(${BRL})\s*</s>`);
const PIX_PRICE = new RegExp(String.raw`class="desconto-a-vista">\s*ou\s*<strong[^>]*>\s*(${BRL})\s*</strong>\s*via Pix`, 'i');

/** "768.60" (o `data-sell-price` e o `produto_preco`) para centavos, sem ponto flutuante. */
function decimalToCents(text: string, field: string): number {
	const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
	if (!match) throw new ParseError(field, `valor inválido: ${JSON.stringify(text)}`);
	return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

/** Preços de um bloco `acoes-produto`. Bloco de esgotado ("Avise-me") não tem nenhum. */
function readPrices(block: string): Prices {
	const sell = /data-sell-price="([^"]*)"/.exec(block);
	if (!sell) return {};
	const prices: Prices = { priceCents: decimalToCents(sell[1], 'preço') };
	const list = LIST_PRICE.exec(block);
	if (list) {
		const cents = parseBrl(list[1]);
		if (cents > prices.priceCents!) prices.listPriceCents = cents;
	}
	const pix = PIX_PRICE.exec(block);
	if (pix) {
		const cents = parseBrl(pix[1]);
		if (cents > 0 && cents < prices.priceCents!) prices.pixPriceCents = cents;
	}
	return prices;
}

/** Blocos `acoes-produto` por `data-variacao-id` (`''` é o do produto). Vale o primeiro de cada. */
function readBlocks(html: string): Map<string, Block> {
	const blocks = new Map<string, Block>();
	for (const m of html.matchAll(BLOCK_TAG)) {
		const [, className, productId, id] = m;
		if (blocks.has(id)) continue;
		const classes = className.split(/\s+/);
		let body: string;
		try {
			body = readBalancedDiv(html, m.index);
		} catch (e) {
			throw new ParseError('preço', (e as Error).message);
		}
		blocks.set(id, { productId, available: classes.includes('disponivel'), prices: readPrices(body) });
	}
	return blocks;
}

/** Rótulo de cada valor da grade, na ordem da loja. */
function readLabels(html: string): Array<{ id: string; label: string }> {
	const labels: Array<{ id: string; label: string }> = [];
	const seen = new Set<string>();
	for (const m of html.matchAll(/<a\b[^>]*\bclass="atributo-item"[^>]*>/g)) {
		const id = /\bdata-variacao-id="(\d+)"/.exec(m[0])?.[1];
		const name = /\bdata-variacao-nome="([^"]*)"/.exec(m[0])?.[1];
		if (id === undefined || name === undefined || seen.has(id)) continue;
		seen.add(id);
		labels.push({ id, label: decodeEntities(name).trim() });
	}
	return labels;
}

function readGradeCount(html: string): number {
	const match = /\bvar grades\s*=\s*(?:\[([^\]]*)\]|undefined\b)/.exec(html);
	if (!match) throw new ParseError('tamanhos', 'var grades não encontrada');
	return (match[1] ?? '').split(',').filter((id) => id.trim() !== '').length;
}

function buildSizes(html: string, blocks: Map<string, Block>): SizeState[] {
	const grades = readGradeCount(html);
	if (grades === 0) {
		const product = blocks.get('');
		if (!product) throw new ParseError('tamanhos', 'produto sem grade e sem o bloco acoes-produto dele');
		return [{ label: ONE_SIZE_LABEL, available: product.available, variantId: product.productId }];
	}
	if (grades > 1) throw new ParseError('grade', `produto com ${grades} grades; o módulo ainda não separa o estoque por elas`);

	const labels = readLabels(html);
	if (labels.length === 0) throw new ParseError('tamanhos', 'nenhum atributo-item com data-variacao-nome');
	const sized = labels.map(({ id, label }) => {
		const block = blocks.get(id);
		if (!block) throw new ParseError('tamanhos', `tamanho ${label} sem bloco acoes-produto`);
		return { label, block };
	});

	// Preço só por tamanho quando os tamanhos à venda cobram diferente.
	const priced = sized.filter(({ block }) => block.prices.priceCents !== undefined);
	const key = ({ prices }: Block) => `${prices.priceCents}/${prices.listPriceCents}/${prices.pixPriceCents}`;
	const pricesVary = new Set(priced.map(({ block }) => key(block))).size > 1;
	return sized.map(({ label, block }) => {
		const size: SizeState = { label, available: block.available, variantId: block.productId };
		if (pricesVary && block.prices.priceCents !== undefined) Object.assign(size, block.prices);
		return size;
	});
}

export function parseLojaIntegrada(html: string): ProductSnapshot {
	const title = metaContent(html, 'og:title');
	if (!title) throw new ParseError('título', 'og:title não encontrado');
	const blocks = readBlocks(html);
	const sizes = buildSizes(html, blocks);

	// Preços do produto: os do bloco do produto; com tudo esgotado, o produto_preco.
	const product = blocks.get('')?.prices ?? {};
	let priceCents = product.priceCents;
	if (priceCents === undefined) {
		const fallback = /\bvar produto_preco\s*=\s*([\d.]+)/.exec(html);
		if (!fallback) throw new ParseError('preço', 'sem data-sell-price no bloco do produto e sem produto_preco');
		priceCents = decimalToCents(fallback[1], 'preço');
	}
	if (priceCents <= 0) throw new ParseError('preço', 'preço zerado');
	const snapshot: ProductSnapshot = { title, priceCents, sizes };
	if (product.listPriceCents !== undefined) snapshot.listPriceCents = product.listPriceCents;
	if (product.pixPriceCents !== undefined) snapshot.pixPriceCents = product.pixPriceCents;
	const imageUrl = ogImageUrl(html);
	if (imageUrl) snapshot.imageUrl = imageUrl;
	return snapshot;
}

const isLojaIntegrada = (html: string): boolean => metaContent(html, 'generator') === GENERATOR;

/**
 * Sem `soldOutIntervalMs`: com o meu tamanho esgotado, a checagem fica no
 * padrão de 120 min (`SOLD_OUT_INTERVAL_MS`), e não nos 30 min da Uoou e da
 * Nuvemshop. Nas lojas monitoradas desta plataforma, a reposição não esgota
 * logo depois de chegar, então 2 h ainda dão tempo.
 */
export const lojaintegrada: StoreAdapter = {
	id: 'lojaintegrada',
	isProductPage: (html) => isLojaIntegrada(html) && PRODUCT_ID.test(html) && html.includes('class="acoes-produto'),
	detect: isLojaIntegrada,
	productKey: pathProductKey,
	parse: parseLojaIntegrada,
};
