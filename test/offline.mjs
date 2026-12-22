/**
 * Offline-Test des n8n-Nodes: ohne API-Key, ohne Netz, ohne n8n-Installation.
 *
 * Der GEBAUTE Node (dist/) läuft gegen einen nachgebauten Ausführungskontext;
 * httpRequestWithAuthentication liefert feste Antworten samt Antwort-Headern.
 *
 * Aufruf:   npm run build && npm run test:offline
 */

import { createRequire } from 'node:module';

const { Easycompliance } = createRequire(import.meta.url)('../dist/nodes/Easycompliance/Easycompliance.node.js');

let passed = 0;
let failed = 0;
function check(label, condition, detail = '') {
	if (condition) {
		passed++;
	} else {
		failed++;
		console.log(`FAIL  ${label}${detail !== '' ? ` – ${detail}` : ''}`);
	}
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Node einmal ausführen; Rückgabe: Ausgabe, gesendeter Body, Fehlermeldung. */
async function run(parameters, response) {
	let sent;
	const context = {
		getInputData: () => [{ json: {} }],
		getCredentials: async () => ({ sanctionsUrl: 'https://api.test/easy.api', pepUrl: 'https://api.test/pep.api' }),
		getNodeParameter: (name, _index, fallback) => parameters[name] ?? fallback,
		getNode: () => ({ name: 'easycompliance', type: 'easycompliance' }),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async (_credential, options) => {
				sent = options;
				return response;
			},
		},
	};
	try {
		const result = await new Easycompliance().execute.call(context);
		return { out: result[0][0].json, sent: sent?.body, url: sent?.url };
	} catch (error) {
		return { error: error.message, sent: sent?.body };
	}
}

const CHECKED = { 'x-rules50': 'EU,OFAC', 'x-rules50-status': 'checked', 'x-rules50-data-date': 'EU=2026-11-25,OFAC=2026-11-25' };
const check1 = (extra = {}, list = 'sanctions', operation = 'check') => ({ list, operation, name: 'Beispiel GmbH', additionalOptions: extra });
const hit = { percent: 100, data: { header: { origin: 'eu-listing-official-journal' } } };
const ruleHit = { percent: 100, rules50: { classification: 'threshold_reached' } };
const ruleNote = { percent: 100, rules50: { classification: 'note' } };

let r = await run(check1(), { statusCode: 204, body: '', headers: { 'X-Rules50': 'none', 'X-Rules50-Status': 'off', 'X-Notes': 'name-double-encoded' } });
check('kein Treffer: Hinweis und Stand der 50%-Regeln', r.out?.hit === false && same(r.out.notes, ['name-double-encoded']) && same(r.out.rules50, { status: 'off', checkedRules: [] }), JSON.stringify(r));
check('ohne Optionen bleibt die Anfrage, wie sie war', same(r.sent, { method: 1, name: 'Beispiel GmbH' }), JSON.stringify(r.sent));

r = await run(check1({ rules50: 'on', rules50Notes: true, showMatchedName: true }), { statusCode: 200, body: JSON.stringify([hit, ruleHit, ruleNote]), headers: { ...CHECKED, 'x-notes': 'eu-listing-official-journal' } });
check('Optionen werden zu Parametern', r.sent?.rules50 === 1 && r.sent.rules50_notes === 1 && r.sent.show_matched_name === 1, JSON.stringify(r.sent));
check('Hinweise der 50%-Regeln zählen nicht als Treffer', r.out?.hitCount === 2 && r.out.hits.length === 2 && r.out.rules50Notes?.length === 1);
check('geprüfte Regeln und Datenstand', same(r.out?.rules50, { status: 'checked', checkedRules: ['EU', 'OFAC'], dataDate: CHECKED['x-rules50-data-date'] }));
check('Kennung der Ergänzung aus dem Amtsblatt', same(r.out?.notes, ['eu-listing-official-journal']));

r = await run(check1({ rules50Notes: true }), { statusCode: 200, body: [ruleNote], headers: CHECKED });
check('nur ein Hinweis: hit=false', r.out?.hit === false && r.out.hitCount === 0 && r.out.rules50Notes?.length === 1);
r = await run(check1({ rules50: 'off' }), { statusCode: 204, body: '' });
check('Überspringen wird 0, fehlende Header stören nicht', r.sent?.rules50 === 0 && same(r.out?.notes, []) && !('rules50' in r.out));

r = await run(check1({ rules50: 'on' }, 'pep'), { statusCode: 204, body: '' });
check('50%-Regeln bei PEP abgelehnt, keine Anfrage', /only available for the sanctions lists/.test(r.error ?? '') && r.sent === undefined);
r = await run(check1({ rules50: 'off' }, 'pep'), { statusCode: 204, body: '', headers: {} });
check('PEP ohne rules50', r.out?.hit === false && !('rules50' in r.sent) && r.url.endsWith('/pep.api'));

for (const [status, body, needle] of [
	[400, { error: 'Missing or empty name' }, 'Missing or empty name (HTTP 400)'],
	[403, '{"error":"50% rules are not booked for this account"}', '50% rules are not booked for this account (HTTP 403)'],
	[429, { error: 'Test request limit reached (100 requests per test period)' }, '(HTTP 429)'],
	[503, { error: '50% rules temporarily unavailable, please retry later' }, 'please retry later (HTTP 503)'],
	[502, '<html>Bad Gateway</html>', 'unexpected HTTP status 502'],
	[401, 'Wrong API KEY', 'invalid API key'],
	[200, '<html>kaputt</html>', 'HTTP 200 without a result array'],
]) {
	r = await run(check1(), { statusCode: status, body, headers: {} });
	check(`Fehlerbild ${status}`, (r.error ?? '').includes(needle), r.error);
}

r = await run({ list: 'sanctions', operation: 'getHits' }, { statusCode: 200, body: [{ name: 'A', result: [hit] }], headers: { ...CHECKED, 'x-notes': 'eu-listing-official-journal' } });
check('Treffer der letzten 24 Stunden mit Hinweis', r.out?.hitCount === 1 && same(r.out.notes, ['eu-listing-official-journal']) && r.out.rules50?.status === 'checked');
r = await run({ list: 'sanctions', operation: 'lastUpdate' }, { statusCode: 200, body: '22.12.2026', headers: {} });
check('Listenstand', same(r.out, { lastUpdate: '22.12.2026' }));
r = await run({ list: 'sanctions', operation: 'removeName', nameToRemove: 'X' }, { statusCode: 204, body: '', headers: {} });
check('Entfernen', same(r.out, { removed: false }));

console.log(`${failed === 0 ? 'OK' : 'FEHLGESCHLAGEN'}: ${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed === 0 ? 0 : 1);
