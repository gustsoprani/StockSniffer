/**
 * Regras de privacidade das fixtures, sem acesso a disco, para os testes
 * rodarem igual aos scripts. Uma fixture guarda a estrutura da página da loja,
 * e nenhum valor que leve de volta à peça: ids, preços, datas, SKU, fotos,
 * cores, nomes e domínio são trocados.
 *
 * `fictionalize` aplicada duas vezes dá o mesmo texto. É assim que o teste
 * confere as fixtures commitadas: se ela mudar alguma coisa, sobrou valor real.
 */

/** Ids fictícios: 9000001, 9000002... na ordem em que aparecem no arquivo. */
const FIRST_ID = 9_000_001;
const LAST_ID = 9_009_999;

/** O preço principal vira R$ 200,00, e os outros mudam na mesma proporção. O preço real não fica em lugar nenhum. */
const MAIN_PRICE_CENTS = 20_000;

const DATE = '2026-01-01';
const HOST = 'loja.example';
/** Servidores das plataformas, os mesmos para qualquer loja. */
const PLATFORM_HOSTS = new Set([
	HOST,
	'schema.org',
	'adaptive-images.uooucdn.com.br',
	'acdn-us.mitiendanube.com',
	'cdn.awsli.com.br',
	'cdn.shopify.com',
]);

/** Aspas de JSON, puras ou dentro de um atributo HTML. */
const Q = '(?:"|&quot;)';
const TEXT = '(?:[^"\\\\]|\\\\.)*';

const HOST_IN_URL = /(?<=(?:\\?\/){2})[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}([T ])\d{2}:\d{2}:\d{2}/g;
const PHOTO = /(?<=[po]v)(\\?\/)[0-9a-f]{2}\\?\/[0-9a-f]{2}\\?\/[0-9a-f]{2}\\?\/([0-9a-f]{16,})/g;
const ID = new RegExp(
	[
		`(?<=${Q}(?:id|productId)${Q}:\\s*`,
		'(?:slot|data-variant-id|data-variacao-id|data-grade-id)="',
		'variant-id-',
		'"variants":\\[[\\d,]*',
		'var grades = \\[[\\d, ]*)',
	].join('|') + '(?<!\\d)\\d{4,}',
	'g',
);

/** Cor em hexadecimal (`#abc`, `#aabbcc`). O `&` antes é de entidade do HTML (`&#128512;`), que não é cor. */
const COLOR = /(?<!&)#(?:[0-9a-f]{3}){1,2}(?![0-9a-z])/gi;
/** Preto, branco e cinza estão em qualquer página. A cor de uma peça, escolhida pela loja, leva de volta a ela. */
const NEUTRAL_COLOR = /^#(?:(.)\1\1|(..)\2\2)$/i;
const BLACK = '#000000';

/** Preço em centavos (`"price":20000`). O zero da Shopify quer dizer "sem preço" e fica. */
const CENTS = new RegExp(`(?<=${Q}(?:(?:compare_at_)?price(?:_min|_max|_number_raw)?)${Q}:\\s*)\\d+`, 'g');
/** Preço em reais como número (`price_number`, da Nuvemshop). */
const REAIS_NUMBER = new RegExp(`(?<=${Q}(?:\\w*price_number|\\w*_amount_number)${Q}:\\s*)\\d+(?:\\.\\d+)?`, 'g');
/** Preço em reais com ponto (`"price": "200.00"`, `data-sell-price="200.00"`). */
const REAIS_DOT = /(?<="price":\s*"|itemprop="price" content="|data-sell-price="|var produto_preco = )\d+\.\d{2}/g;
/** Preço escrito para o cliente (`R$ 1.200,00`). */
const REAIS_TEXT = /(?<=R\$(?:\s|&nbsp;)?)\d{1,3}(?:\.\d{3})*,\d{2}/g;

/** Onde achar o preço principal, em ordem: o da peça vem antes do de vitrines e de blocos repetidos. */
const MAIN_PRICE = [
	{ regex: /window\.productInfo = .*?"price":(\d+)/, toCents: Number },
	{ regex: /js-product-detail[\s\S]*?&quot;price_number_raw&quot;:(\d+)/, toCents: Number },
	{ regex: /&quot;price_number_raw&quot;:(\d+)/, toCents: Number },
	{ regex: /"price":\s*(\d+)/, toCents: Number },
	{ regex: /var produto_preco = (\d+\.\d{2})/, toCents: reaisToCents },
	{ regex: /R\$(?:\s|&nbsp;)?([\d.]+,\d{2})/, toCents: brlToCents },
];

/** @param {string} value */
function reaisToCents(value) {
	return Math.round(Number(value) * 100);
}

/** @param {string} value */
function brlToCents(value) {
	return Number(value.replace(/\D/g, ''));
}

/** @param {number} cents */
function centsToBrl(cents) {
	const [reais, rest] = (cents / 100).toFixed(2).split('.');
	return `${reais.replace(/\B(?=(\d{3})+$)/g, '.')},${rest}`;
}

/** @param {string} text */
function fictionalPrices(text) {
	let main = 0;
	for (const { regex, toCents } of MAIN_PRICE) {
		main = toCents(regex.exec(text)?.[1] ?? '0');
		if (main > 0) break;
	}
	if (!(main > 0)) return text;
	/** @param {number} cents */
	const scale = (cents) => Math.round((cents * MAIN_PRICE_CENTS) / main);
	return text
		.replace(CENTS, (value) => String(scale(Number(value))))
		.replace(REAIS_NUMBER, (value) => String(scale(reaisToCents(value)) / 100))
		.replace(REAIS_DOT, (value) => (scale(reaisToCents(value)) / 100).toFixed(2))
		.replace(REAIS_TEXT, (value) => centsToBrl(scale(brlToCents(value))));
}

/** Numera os valores na ordem em que aparecem; valor repetido recebe o mesmo número. */
function numbering() {
	/** @type {Map<string, number>} */
	const seen = new Map();
	return (/** @type {string} */ value) => {
		if (!seen.has(value)) seen.set(value, seen.size + 1);
		return /** @type {number} */ (seen.get(value));
	};
}

/**
 * Nomes na página da Uoou, a única que vai para a fixture com os blocos
 * originais. As outras plataformas têm a página montada do zero pelo script.
 * @param {string} text
 */
function fictionalNames(text) {
	if (!text.includes('window.productInfo = ')) return text;
	const productName = 'PRODUTO DE TESTE';
	const storeName = 'Loja de teste';
	return text
		.replace(/<title>[\s\S]*?<\/title>/, `<title>${productName} | ${storeName}</title>`)
		.replace(new RegExp(`("@type": "Product",\\s*"name": )"${TEXT}"`), `$1"${productName}"`)
		.replace(new RegExp(`("@type": "Brand",\\s*"name": )"${TEXT}"`), `$1"${storeName}"`)
		.replace(new RegExp(`("description": )"${TEXT}"`), '$1"Descrição de teste."')
		.replace(new RegExp(`("category": )"${TEXT}"`), '$1"Roupas"')
		.replace(/("url": )"[^"]*"/g, `$1"https://${HOST}/produto-teste"`)
		.replace(/("rating(?:Count|Value)": )"[^"]*"/g, '$1"5"')
		.replace(/("reviewCount": )"[^"]*"/, '$1"5"')
		.replace(new RegExp(`(window\\.productInfo = \\{"name":)"${TEXT}"`), `$1"${productName}"`)
		.replace(new RegExp(`("productName":)"${TEXT}"`, 'g'), `$1"${productName}"`)
		.replace(new RegExp(`("settings":)"${TEXT}"`, 'g'), `$1"${storeName}"`);
}

/**
 * Troca os valores reais de uma fixture já reduzida por fictícios.
 * @param {string} text
 */
export function fictionalize(text) {
	const id = numbering();
	const sku = numbering();
	const photo = numbering();
	return (
		fictionalPrices(fictionalNames(text))
			.replace(/(<!-- Fixture reduzida gerada por \S+) a partir de .*? -->/, '$1 -->')
			.replace(HOST_IN_URL, (host) => (PLATFORM_HOSTS.has(host) ? host : HOST))
			.replace(TIMESTAMP, (_, separator) => `${DATE}${separator}00:00:00`)
			.replace(PHOTO, (_, slash, hash) => [slash, slash, slash, slash].join('00') + String(photo(hash)).padStart(26, '0'))
			.replace(/a\d{5}-\w+(?=\\?\/[po]v\\?\/)/g, 'a00001-teste00001')
			.replace(/(\/0{25}\d\/)[\w-]+(?=-large-\d)/g, '$1produto-teste')
			.replace(/("sku":\s*)"([^"]+)"/g, (_, key, value) => `${key}"SKU-${sku(value)}"`)
			.replace(COLOR, (color) => (NEUTRAL_COLOR.test(color) ? color : BLACK))
			.replace(ID, (value) => String(FIRST_ID - 1 + id(value)))
			// Parcelas da Nuvemshop, com as taxas da loja. O parser não lê.
			.replace(/(&quot;installments_data&quot;:&quot;)\{.*?\}(?=&quot;[,}])/g, '$1{}')
	);
}

/**
 * O que ainda parece real, em qualquer lugar do texto: número comprido fora da
 * faixa fictícia, hash, cor, data e domínio. Pega o que `fictionalize` não
 * conhece, como o atributo de id de uma plataforma nova.
 * @param {string} text
 * @returns {string[]}
 */
export function realLookingValues(text) {
	const found = [];
	for (const [value] of text.matchAll(COLOR)) if (!NEUTRAL_COLOR.test(value)) found.push(value);
	for (const [value] of text
		.replace(CENTS, '')
		.replace(COLOR, '')
		.matchAll(/(?<!&#|[0-9a-z])\d{5,}(?![0-9a-z])/gi)) {
		const number = Number(value);
		if (number >= 10_000 && (number < FIRST_ID || number > LAST_ID)) found.push(value);
	}
	for (const [value] of text.matchAll(/(?<![0-9a-z])[0-9a-f]{16,}(?![0-9a-z])/gi)) {
		if (/[a-f]/i.test(value)) found.push(value);
	}
	for (const [value] of text.matchAll(/(?<!\d)20\d{2}-\d{2}-\d{2}(?!\d)/g)) if (value !== DATE) found.push(value);
	for (const [value] of text.matchAll(HOST_IN_URL)) if (!PLATFORM_HOSTS.has(value)) found.push(value);
	return [...new Set(found)];
}

/**
 * Último passo de todo script que grava fixture: troca os valores e recusa o que sobrar.
 * @param {string} text
 */
export function sealFixture(text) {
	const sealed = fictionalize(text);
	const left = realLookingValues(sealed);
	if (left.length > 0) throw new Error(`a fixture ainda tem valor que parece real: ${left.join(', ')}`);
	return sealed;
}
