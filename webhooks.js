/**
 * Webhooks for FaxStore - by Weblutions
 *
 * Sends FaxStore events to any URL as signed JSON, for Zapier, Make, n8n or your own code. Failed deliveries are
 * retried, and every delivery is kept in a log at /staff/webhooks. Endpoints are saved in apps/configs/webhooks.json.
 */
const crypto = require('crypto');
const { log } = require('../src/utils/log');

const VERSION = '1.0.0';
const APP_ID = 'webhooks';
const RETRY_MINUTES = [1, 5, 30, 120, 480];
const PER_PAGE = 50;

// Every event FaxStore emits, by group: name: [description, ...the names of its arguments]
const EVENTS = {
    'Checkout': {
        createCheckout: ['A customer started a checkout', 'user', 'items', 'total', 'promo', 'method'],
        checkoutReturn: ['A cart checkout was paid', 'user', 'method', 'cart', 'total'],
        checkoutCancel: ['A customer cancelled on the payment page', 'user'],
        checkoutExpired: ['A checkout was not paid in time', 'session']
    },
    'Invoices': {
        invoiceCreated: ['An invoice was created', 'invoiceId', 'invoicedUser', 'staffUser', 'items', 'createdAt', 'due'],
        invoiceEdited: ['An invoice was edited or deleted', 'invoice', 'staffUser', 'deleted'],
        invoiceUpdated: ['An invoice is now due or overdue', 'invoiceId', 'user', 'due', 'state'],
        invoicePaid: ['An invoice was paid', 'invoiceId', 'method', 'paymentId', 'payment', 'total']
    },
    'Subscriptions': {
        subscriptionInvoiceCreated: ['A subscription renewal invoice was created', 'invoiceId', 'user', 'items', 'expiry'],
        subscriptionCancelled: ['A subscription was cancelled', 'subscription', 'staffUser'],
        subscriptionEdited: ['A subscription was edited', 'subscription', 'staffUser'],
        subscriptionEnded: ['A subscription ended', 'subscription', 'userId']
    },
    'Customers': {
        createUserAccount: ['A new account was made', 'user', 'provider'],
        login: ['A user signed in', 'user', 'dbUser'],
        logout: ['A user signed out', 'user'],
        notificationCreated: ['A user was sent a notification', 'userId', 'redirect', 'details'],
        userAccountDelete: ['An account was deleted', 'staffUserId', 'userId'],
        userAccountBan: ['A user was banned', 'staffUserId', 'user'],
        userAccountUnban: ['A user was unbanned', 'staffUserId', 'user'],
        userAccountDisabled: ['An account was disabled', 'staffUserId', 'user'],
        userAccountUndisabled: ['An account was enabled again', 'staffUserId', 'user'],
        userAccountStaffNoteEdited: ['A staff note was edited', 'staffUserId', 'note'],
        prebanCreated: ['A pre-ban was added', 'staffUserId', 'preban'],
        prebanDelete: ['A pre-ban was removed', 'staffUser', 'preban']
    },
    'Owned items': {
        userItemAdded: ['Staff gave a customer a product', 'data'],
        userCustomItemAdded: ['Staff gave a customer a custom file', 'data'],
        userItemRemoved: ['Staff took a product from a customer', 'data'],
        userItemDownloaded: ['A customer downloaded a product', 'data'],
        addDiscordRole: ['Discord roles were given', 'userId', 'roles'],
        removeDiscordRole: ['Discord roles were taken away', 'userId', 'roles']
    },
    'Products': {
        storeListingCreate: ['A product was created', 'staffUser', 'product'],
        storeListingEdit: ['A product was edited', 'staffUser', 'productId', 'product'],
        storeListingPause: ['A product was paused or unpaused', 'staffUser', 'productId', 'paused'],
        storeListingDelete: ['A product was deleted', 'staffUser', 'productId', 'product'],
        productPagePublish: ['A product page was published', 'staffUser', 'productId', 'layout'],
        categoryPagePublish: ['A category page was published', 'staffUser', 'categoryId', 'layout'],
        releaseCreate: ['A product release was posted', 'product', 'release', 'releaseId', 'staffUser'],
        releaseEdit: ['A release was edited', 'release', 'staffUser'],
        releaseDelete: ['A release was deleted', 'release', 'staffUser'],
        packageCreated: ['A package was created', 'staffUser', 'packageId', 'package', 'createdAt'],
        packageEdited: ['A package was edited', 'staffUser', 'packageId', 'package'],
        packageDeleted: ['A package was deleted', 'staffUser', 'packageId', 'package']
    },
    'Quotes': {
        quoteCreated: ['A quote was created', 'user', 'quoteId', 'quote', 'createdAt'],
        quoteEdited: ['A quote was edited', 'user', 'quoteId', 'quote'],
        quoteAccepted: ['A quote was accepted', 'userId', 'quoteId']
    },
    'Reviews': {
        reviewCreated: ['A review was posted', 'user', 'reviewId', 'review'],
        reviewResponse: ['Staff replied to a review', 'user', 'reviewId', 'comment'],
        reviewDeleted: ['A review was deleted', 'user', 'reviewId']
    },
    'Forms & blog': {
        formCreate: ['A form was created', 'user', 'form'],
        formSubmitted: ['A form was submitted', 'user', 'submissionId', 'form', 'fields'],
        formReply: ['Someone replied to a form submission', 'user', 'replyId', 'comment'],
        formDelete: ['A form was deleted', 'user', 'form'],
        blogpostCreate: ['A blog post was published', 'userId', 'post'],
        blogpostDelete: ['A blog post was deleted', 'userId', 'blogpostId']
    },
    'Abandoned carts': {
        cartAbandoned: ['A cart was abandoned', 'cart', 'details'],
        cartReminderSent: ['A cart reminder was sent', 'cart', 'details'],
        cartRecovered: ['An abandoned cart was recovered', 'cart', 'details'],
        cartFeedback: ['A customer said why they left', 'cart', 'details'],
        browseReminderSent: ['A browse reminder was sent', 'view', 'details']
    },
    'Payment Protection': {
        paymentRefunded: ['A payment was refunded', 'case', 'payment'],
        paymentDisputed: ['A payment was disputed', 'case', 'payment'],
        paymentDisputeClosed: ['A dispute was won or lost', 'case', 'payment'],
        paymentAccessRevoked: ['Access was taken away after a dispute', 'case', 'revoked'],
        paymentAccessRestored: ['Access was given back', 'case', 'restored']
    }
};
const ARGS = Object.assign({}, ...Object.values(EVENTS));

// Never sent: passwords, tokens and secrets, IP addresses, and big lists that aren't useful
const HIDDEN = /password|token|secret|^2fa$|^ip$|^emailVerify$|^CfxData$|^_raw$|^_json$|^guilds$|^notis$/i;
const PEOPLE = new Set(['user', 'staffUser', 'dbUser', 'invoicedUser']);
const person = u => ({id: String(u.userId ?? u.id ?? ''), username: u.username ?? null, email: u.email ?? u.userEmail ?? null, avatar: u.avatar ?? u.userImage ?? null});

function clean(value, depth = 0) {
    if(typeof value === 'bigint') return value.toString();
    if(value instanceof Date) return value.toISOString();
    if(typeof value === 'function' || Buffer.isBuffer(value) || depth > 8) return undefined;
    if(!value || typeof value !== 'object') return value;
    if(Array.isArray(value)) return value.map(v => clean(v, depth + 1) ?? null);
    const out = {};
    for(const [key, v] of Object.entries(value)) {
        if(HIDDEN.test(key)) continue;
        const next = PEOPLE.has(key) && v && typeof v === 'object' ? person(v) : clean(v, depth + 1);
        if(next !== undefined) out[key] = next;
    }
    return out;
}

module.exports = async function(app, connection, bot, faxstore) {
    if(typeof faxstore.apps.migrate !== 'function') return log(`@BOLD@RED[WEBHOOKS]: @RESETWebhooks needs FaxStore 3.4.0 or newer. Update FaxStore to use it.`);
    const {getUserInfo, hasPermission, createAuditLog, config} = faxstore.core;
    const db = (sql, params = []) => connection.promise().query(sql, params).then(r => r[0]);
    const site = async () => (await db('SELECT * FROM sitesettings WHERE id = 1'))[0] || {};
    const domain = String(config.siteInformation.domain || '').replace(/\/+$/, '');
    const cfg = faxstore.apps.config(APP_ID, {endpoints: [], keepDays: 30});
    const newSecret = () => `whsec_${crypto.randomBytes(24).toString('base64url')}`;

    await faxstore.apps.migrate(APP_ID, [{
        table: 'webhook_deliveries',
        action: `CREATE TABLE webhook_deliveries (
            id INT NOT NULL AUTO_INCREMENT,
            eventId VARCHAR(40) NOT NULL,
            endpoint VARCHAR(40) NOT NULL,
            event VARCHAR(100) NOT NULL,
            payload MEDIUMTEXT NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'sending',
            attempts INT NOT NULL DEFAULT 0,
            responseCode INT NULL,
            response TEXT NULL,
            duration INT NULL,
            nextAttemptAt BIGINT NULL,
            createdAt BIGINT NOT NULL,
            PRIMARY KEY (id),
            KEY status_next (status, nextAttemptAt),
            KEY endpoint_created (endpoint, createdAt)
        ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci`
    }]);
    // Deliveries that were mid-send when FaxStore stopped
    await db(`UPDATE webhook_deliveries SET status = 'retrying', nextAttemptAt = ? WHERE status = 'sending'`, [Date.now()]);

    async function queue(event, data, only = null) {
        const endpoints = cfg.get().endpoints.filter(e => only ? e.id === only : e.enabled && (e.events.includes(event) || (e.events.includes('*') && ARGS[event])));
        if(!endpoints.length) return [];
        const eventId = `evt_${crypto.randomBytes(12).toString('hex')}`;
        const payload = JSON.stringify({id: eventId, event, createdAt: new Date().toISOString(), store: {name: (await site()).sitename || null, url: domain}, data});
        const ids = [];
        for(const endpoint of endpoints) ids.push((await db(`INSERT INTO webhook_deliveries (eventId, endpoint, event, payload, createdAt) VALUES (?, ?, ?, ?, ?)`, [eventId, endpoint.id, event, payload, Date.now()])).insertId);
        await Promise.all(ids.map(send));
        return ids;
    }

    async function send(id) {
        const [row] = await db('SELECT * FROM webhook_deliveries WHERE id = ?', [id]);
        const endpoint = cfg.get().endpoints.find(e => e.id === row?.endpoint);
        if(!endpoint) return row && db(`UPDATE webhook_deliveries SET status = 'failed', response = 'This endpoint was deleted.', nextAttemptAt = NULL WHERE id = ?`, [id]);
        const timestamp = Math.floor(Date.now() / 1000), started = Date.now();
        const headers = {
            'Content-Type': 'application/json',
            'User-Agent': `FaxStore-Webhooks/${VERSION}`,
            'X-FaxStore-Event': row.event,
            'X-FaxStore-Event-Id': row.eventId,
            'X-FaxStore-Timestamp': String(timestamp),
            'X-FaxStore-Signature': `sha256=${crypto.createHmac('sha256', endpoint.secret).update(`${timestamp}.${row.payload}`).digest('hex')}`
        };
        for(const line of String(endpoint.headers || '').split('\n')) {
            const i = line.indexOf(':');
            if(i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
        let code = null, response;
        try {
            const res = await fetch(endpoint.url, {method: 'POST', headers, body: row.payload, redirect: 'manual', signal: AbortSignal.timeout(10000)});
            code = res.status;
            response = (await res.text()).slice(0, 2000);
        } catch(err) {
            response = err.name === 'TimeoutError' ? 'No reply within 10 seconds.' : `Couldn't connect: ${err.cause?.code || err.cause?.message || err.message}`;
        }
        const attempts = row.attempts + 1, ok = code >= 200 && code < 300;
        const status = ok ? 'success' : attempts > RETRY_MINUTES.length ? 'failed' : 'retrying';
        await db('UPDATE webhook_deliveries SET status = ?, attempts = ?, responseCode = ?, response = ?, duration = ?, nextAttemptAt = ? WHERE id = ?',
            [status, attempts, code, response, Date.now() - started, status === 'retrying' ? Date.now() + RETRY_MINUTES[attempts - 1] * 60000 : null, id]);
    }

    // Each event gets one listener while any enabled endpoint wants it
    const listeners = new Map();
    function listen() {
        listeners.forEach((fn, name) => faxstore.off(name, fn));
        listeners.clear();
        for(const endpoint of cfg.get().endpoints.filter(e => e.enabled)) {
            for(const name of endpoint.events.includes('*') ? [...Object.keys(ARGS), ...endpoint.events] : endpoint.events) {
                if(name === '*' || listeners.has(name)) continue;
                const fn = (...args) => {
                    const names = ARGS[name]?.slice(1);
                    const data = names ? Object.fromEntries(names.map((n, i) => [n, args[i] ?? null])) : {args};
                    queue(name, clean(data)).catch(err => log(`@BOLD@RED[WEBHOOKS]: @RESETCouldn't send ${name}: ${err.message}`));
                };
                faxstore.on(name, fn);
                listeners.set(name, fn);
            }
        }
    }
    listen();

    let lastCleanup = 0;
    const timer = setInterval(async () => {
        try {
            const due = await db(`SELECT id FROM webhook_deliveries WHERE status = 'retrying' AND nextAttemptAt <= ? ORDER BY nextAttemptAt LIMIT 25`, [Date.now()]);
            for(const {id} of due) {
                const claimed = await db(`UPDATE webhook_deliveries SET status = 'sending' WHERE id = ? AND status = 'retrying'`, [id]);
                if(claimed.affectedRows) send(id).catch(err => log(`@BOLD@RED[WEBHOOKS]: @RESETCouldn't send delivery ${id}: ${err.message}`));
            }
            if(Date.now() - lastCleanup > 3600000) {
                lastCleanup = Date.now();
                await db('DELETE FROM webhook_deliveries WHERE createdAt < ?', [Date.now() - Math.max(Number(cfg.get().keepDays) || 30, 1) * 86400000]);
            }
        } catch(err) {
            log(`@BOLD@RED[WEBHOOKS]: @RESET${err.message}`);
        }
    }, 30000);
    timer.unref();

    async function owner(req, res) {
        if(!req.isAuthenticated()) return void res.redirect('/login');
        const user = await getUserInfo(req, res);
        if(hasPermission(user, 'OWNER')) return user;
        res.render('utils/403', {userInfo: user, siteInfo: await site()});
    }
    const back = (res, path, msg, color = 'green') => res.redirect(`${path}${path.includes('?') ? '&' : '?'}n=${encodeURIComponent(msg)}&nc=${color}`);

    app.get('/staff/webhooks', async (req, res) => {
        const user = await owner(req, res);
        if(!user) return;
        const q = req.query, endpoints = cfg.get().endpoints, week = Date.now() - 7 * 86400000;
        const tab = ['deliveries', 'endpoint'].includes(q.tab) ? q.tab : 'endpoints';
        const view = {tab, endpoints, events: EVENTS, retries: RETRY_MINUTES, keepDays: cfg.get().keepDays};

        if(tab === 'endpoints') {
            view.stats = await db(`SELECT endpoint, status, COUNT(*) AS count FROM webhook_deliveries WHERE createdAt >= ? GROUP BY endpoint, status`, [week]);
            view.last = await db(`SELECT d.endpoint, d.status, d.responseCode, d.createdAt FROM webhook_deliveries d JOIN (SELECT MAX(id) AS id FROM webhook_deliveries GROUP BY endpoint) m ON m.id = d.id`);
            [view.totals] = await db(`SELECT COALESCE(SUM(status = 'success'), 0) AS success, COALESCE(SUM(status = 'failed'), 0) AS failed, COALESCE(SUM(status = 'retrying'), 0) AS retrying FROM webhook_deliveries WHERE createdAt >= ?`, [week]);
        } else if(tab === 'endpoint') {
            view.endpoint = endpoints.find(e => e.id === q.id) || null;
            if(q.id && !view.endpoint) return back(res, '/staff/webhooks', 'That endpoint no longer exists.', 'red');
            view.recent = view.endpoint ? await db(`SELECT id, event, status, responseCode, attempts, createdAt FROM webhook_deliveries WHERE endpoint = ? ORDER BY id DESC LIMIT 5`, [view.endpoint.id]) : [];
        } else if(q.id) {
            [view.delivery] = await db('SELECT * FROM webhook_deliveries WHERE id = ?', [parseInt(q.id, 10) || 0]);
            if(!view.delivery) return back(res, '/staff/webhooks?tab=deliveries', 'That delivery is no longer in the log.', 'red');
        } else {
            const where = [], params = [];
            if(q.endpoint) { where.push('endpoint = ?'); params.push(String(q.endpoint)); }
            if(q.status) { where.push('status = ?'); params.push(String(q.status)); }
            if(q.event) { where.push('event = ?'); params.push(String(q.event)); }
            view.page = Math.max(parseInt(q.page, 10) || 1, 1);
            view.filters = {endpoint: q.endpoint || '', status: q.status || '', event: q.event || ''};
            view.deliveries = await db(`SELECT id, eventId, endpoint, event, status, attempts, responseCode, duration, nextAttemptAt, createdAt FROM webhook_deliveries ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, PER_PAGE + 1, (view.page - 1) * PER_PAGE]);
            view.more = view.deliveries.length > PER_PAGE;
            view.deliveries = view.deliveries.slice(0, PER_PAGE);
        }
        res.render('apps/webhooks', {user, settings: await site(), wh: view});
    });

    app.post('/backend/webhooks/endpoints', async (req, res) => {
        const user = await owner(req, res);
        if(!user) return;
        const b = req.body || {}, endpoints = cfg.get().endpoints;
        const existing = endpoints.find(e => e.id === b.id);
        const formPath = `/staff/webhooks?tab=endpoint${existing ? `&id=${existing.id}` : ''}`;
        let url;
        try { url = new URL(String(b.url || '').trim()); } catch(err) {}
        if(!url || !['http:', 'https:'].includes(url.protocol)) return back(res, formPath, 'Enter a full URL starting with https://', 'red');
        if(/(^|\.)discord(app)?\.com$/i.test(url.hostname) && url.pathname.startsWith('/api/webhooks')) return back(res, formPath, "Discord webhooks only accept messages, not event data. Use Zapier, Make or n8n to post to Discord.", 'red');
        const picked = [].concat(b.events || []).map(String).filter(e => e === '*' || ARGS[e]);
        const other = String(b.other || '').split(/[\s,]+/).filter(e => /^[\w.:-]{1,100}$/.test(e) && !ARGS[e]);
        const events = [...new Set([...picked, ...other])];
        if(!events.length) return back(res, formPath, 'Pick at least one event to send.', 'red');
        const fields = {
            name: String(b.name || '').trim().slice(0, 80) || url.hostname,
            url: url.href,
            events,
            headers: String(b.headers || '').split('\n').map(l => l.trim()).filter(l => /^[\w-]+\s*:/.test(l)).join('\n').slice(0, 2000),
            enabled: b.enabled === 'true'
        };
        if(existing) Object.assign(existing, fields);
        else endpoints.push({id: crypto.randomBytes(6).toString('hex'), ...fields, secret: newSecret(), createdAt: Date.now()});
        cfg.write();
        listen();
        createAuditLog(user.id, 'Webhook Saved', `${existing ? 'updated' : 'added'} the webhook endpoint ${fields.name}.`);
        back(res, '/staff/webhooks', `${fields.name} ${existing ? 'saved' : 'added'}.${existing ? '' : ' Copy its signing secret from the endpoint page if you want to check signatures.'}`);
    });

    app.post('/backend/webhooks/endpoints/:id/:action', async (req, res) => {
        const user = await owner(req, res);
        if(!user) return;
        const endpoints = cfg.get().endpoints, endpoint = endpoints.find(e => e.id === req.params.id);
        if(!endpoint) return back(res, '/staff/webhooks', 'That endpoint no longer exists.', 'red');
        const formPath = `/staff/webhooks?tab=endpoint&id=${endpoint.id}`;
        if(req.params.action === 'test') {
            const event = String(req.body?.event || 'test');
            const [last] = ARGS[event] ? await db('SELECT payload FROM webhook_deliveries WHERE event = ? ORDER BY id DESC LIMIT 1', [event]) : [];
            const data = last ? {...JSON.parse(last.payload).data, test: true} : {test: true, message: `A test from ${(await site()).sitename || 'FaxStore'}. Your webhook is working.`};
            const [id] = await queue(last ? event : 'test', data, endpoint.id);
            return back(res, `/staff/webhooks?tab=deliveries&id=${id}`, last ? `Sent the last ${event} event to ${endpoint.name} as a test.` : `Sent a test event to ${endpoint.name}.`);
        }
        if(req.params.action === 'secret') {
            endpoint.secret = newSecret();
            cfg.write();
            createAuditLog(user.id, 'Webhook Secret Changed', `made a new signing secret for the webhook endpoint ${endpoint.name}.`);
            return back(res, formPath, 'New signing secret made. Update it wherever you check signatures.');
        }
        if(req.params.action !== 'delete') return back(res, '/staff/webhooks', 'Unknown action.', 'red');
        endpoints.splice(endpoints.indexOf(endpoint), 1);
        cfg.write();
        listen();
        await db('DELETE FROM webhook_deliveries WHERE endpoint = ?', [endpoint.id]);
        createAuditLog(user.id, 'Webhook Deleted', `deleted the webhook endpoint ${endpoint.name}.`);
        back(res, '/staff/webhooks', `${endpoint.name} deleted.`);
    });

    app.post('/backend/webhooks/deliveries/:id/resend', async (req, res) => {
        if(!await owner(req, res)) return;
        const id = parseInt(req.params.id, 10) || 0;
        const claimed = await db(`UPDATE webhook_deliveries SET status = 'sending', attempts = 0, nextAttemptAt = NULL WHERE id = ? AND status <> 'sending'`, [id]);
        if(!claimed.affectedRows) return back(res, '/staff/webhooks?tab=deliveries', 'That delivery is being sent right now, or is no longer in the log.', 'red');
        await send(id);
        back(res, `/staff/webhooks?tab=deliveries&id=${id}`, 'Delivery sent again.');
    });

    faxstore.apps.register({
        id: APP_ID, name: 'Webhooks', version: VERSION, author: 'Weblutions', icon: 'webhook', url: 'https://github.com/Weblutions/faxstore-webhooks',
        description: 'Send FaxStore events to Zapier, Make, n8n or any URL, signed and retried, with a delivery log.',
        staffPage: {name: 'Webhooks', link: '/staff/webhooks', icon: 'webhook', id: APP_ID},
        uninstall() {
            clearInterval(timer);
            listeners.forEach((fn, name) => faxstore.off(name, fn));
        }
    }, __filename);
};
