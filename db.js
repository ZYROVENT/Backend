'use strict';

/**
 * Capa de datos sobre MariaDB con la misma forma que el cliente de Supabase.
 *
 * El backend usa el estilo `supabase.from('tabla').select(...).eq(...)`, así que
 * en lugar de reescribir 70 consultas se traduce ese subconjunto a SQL aquí.
 * También implementa las funciones RPC que antes vivían en Postgres y el
 * almacenamiento de stickers contra la API de medios del panel.
 */

const mysql = require('mysql2/promise');

// Columnas booleanas: Postgres devuelve true/false, MySQL tinyint 0/1.
const BOOL_COLUMNS = {
    users: ['is_admin', 'show_online', 'allow_requests'],
    cosmetic_catalog: ['enabled'],
    user_cosmetics: ['equipped'],
    messages: ['read'],
};

// Columnas JSON guardadas como texto (MariaDB no tiene tipo JSON nativo).
const JSON_COLUMNS = {
    cosmetic_catalog: ['sticker_config'],
};

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function ident(name) {
    if (!IDENT.test(String(name))) throw new Error(`Identificador no válido: ${name}`);
    return `\`${name}\``;
}

function dbError(message) {
    const error = new Error(message);
    error.code = 'DB_ERROR';
    return error;
}

// Convierte un Date/ISO a la forma que acepta MySQL DATETIME.
function toSqlValue(value) {
    if (value === undefined) return undefined;
    if (value instanceof Date) {
        return value.toISOString().slice(0, 19).replace('T', ' ');
    }
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) {
        return value.slice(0, 19).replace('T', ' ');
    }
    if (value !== null && typeof value === 'object') {
        return JSON.stringify(value);
    }
    return value;
}

function splitTopLevel(value, separator) {
    const parts = [];
    let depth = 0;
    let current = '';
    for (const char of String(value)) {
        if (char === '(') depth += 1;
        if (char === ')') depth -= 1;
        if (char === separator && depth === 0) {
            parts.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    if (current.trim()) parts.push(current);
    return parts.map(part => part.trim()).filter(Boolean);
}

function parseColumnList(columns) {
    const text = String(columns || '*').replace(/\s+/g, ' ').trim();
    if (!text || text === '*') return '*';
    const list = text.split(',').map(part => part.trim()).filter(Boolean);
    return list.map(column => {
        const [name, alias] = column.split(/\s+as\s+/i).map(piece => piece && piece.trim());
        return alias ? `${ident(name)} AS ${ident(alias)}` : ident(name);
    }).join(', ');
}

// Traduce "col.eq.valor" y grupos and(...)/or(...) del formato de Supabase.
function parseFilterExpression(expression, params) {
    const terms = splitTopLevel(expression, ',');
    const groups = terms.map(term => {
        if (/^and\(/i.test(term) && term.endsWith(')')) {
            return `(${splitTopLevel(term.slice(4, -1), ',').map(inner => parseFilterExpression(inner, params)).join(' AND ')})`;
        }
        if (/^or\(/i.test(term) && term.endsWith(')')) {
            return `(${splitTopLevel(term.slice(3, -1), ',').map(inner => parseFilterExpression(inner, params)).join(' OR ')})`;
        }
        const match = /^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z]+)\.(.*)$/.exec(term);
        if (!match) throw new Error(`Filtro no válido: ${term}`);
        const [, column, op, rawValue] = match;
        switch (op.toLowerCase()) {
            case 'eq':
                if (rawValue === 'null') return `${ident(column)} IS NULL`;
                params.push(toSqlValue(rawValue));
                return `${ident(column)} = ?`;
            case 'neq':
                if (rawValue === 'null') return `${ident(column)} IS NOT NULL`;
                params.push(toSqlValue(rawValue));
                return `${ident(column)} <> ?`;
            case 'gt': params.push(toSqlValue(rawValue)); return `${ident(column)} > ?`;
            case 'gte': params.push(toSqlValue(rawValue)); return `${ident(column)} >= ?`;
            case 'lt': params.push(toSqlValue(rawValue)); return `${ident(column)} < ?`;
            case 'lte': params.push(toSqlValue(rawValue)); return `${ident(column)} <= ?`;
            case 'like':
            case 'ilike':
                params.push(rawValue);
                return `${ident(column)} LIKE ?`;
            case 'is':
                if (rawValue === 'null') return `${ident(column)} IS NULL`;
                if (rawValue === 'true') return `${ident(column)} = 1`;
                if (rawValue === 'false') return `${ident(column)} = 0`;
                throw new Error(`Valor no válido para is(): ${rawValue}`);
            case 'in': {
                const values = rawValue.replace(/^\(|\)$/g, '').split(',').map(item => item.trim()).filter(Boolean);
                if (!values.length) return '1 = 0';
                values.forEach(item => params.push(toSqlValue(item)));
                return `${ident(column)} IN (${values.map(() => '?').join(', ')})`;
            }
            default:
                throw new Error(`Operador no soportado: ${op}`);
        }
    });
    return groups.join(' OR ');
}

class QueryBuilder {
    constructor(client, table) {
        this.client = client;
        this.table = table;
        this.action = null;
        this.columns = '*';
        this.countOnly = false;
        this.payload = null;
        this.options = {};
        this.filters = [];
        this.orders = [];
        this.limitValue = null;
        this.singleMode = null;
        this.returning = false;
    }

    select(columns = '*', options = {}) {
        this.columns = columns || '*';
        if (options && options.head && options.count) this.countOnly = true;
        if (this.action && this.action !== 'select') this.returning = true;
        else this.action = 'select';
        return this;
    }

    insert(payload) {
        this.action = 'insert';
        this.payload = payload;
        return this;
    }

    update(payload) {
        this.action = 'update';
        this.payload = payload;
        return this;
    }

    upsert(payload, options = {}) {
        this.action = 'upsert';
        this.payload = payload;
        this.options = options || {};
        return this;
    }

    delete() {
        this.action = 'delete';
        return this;
    }

    eq(column, value) {
        this.filters.push({ column, op: '=', value });
        return this;
    }

    neq(column, value) {
        this.filters.push({ column, op: '<>', value });
        return this;
    }

    gt(column, value) { this.filters.push({ column, op: '>', value }); return this; }
    gte(column, value) { this.filters.push({ column, op: '>=', value }); return this; }
    lt(column, value) { this.filters.push({ column, op: '<', value }); return this; }
    lte(column, value) { this.filters.push({ column, op: '<=', value }); return this; }

    like(column, value) {
        this.filters.push({ column, op: 'LIKE', value });
        return this;
    }

    ilike(column, value) {
        this.filters.push({ column, op: 'LIKE', value });
        return this;
    }

    is(column, value) {
        this.filters.push({ column, op: 'IS', value });
        return this;
    }

    in(column, values) {
        this.filters.push({ column, op: 'IN', value: values });
        return this;
    }

    or(expression) {
        this.filters.push({ raw: expression });
        return this;
    }

    order(column, options = {}) {
        this.orders.push({ column, ascending: options.ascending !== false });
        return this;
    }

    limit(value) {
        this.limitValue = value;
        return this;
    }

    single() {
        this.singleMode = 'single';
        return this;
    }

    maybeSingle() {
        this.singleMode = 'maybe';
        return this;
    }

    whereSql(params) {
        const parts = [];
        for (const filter of this.filters) {
            if (filter.raw !== undefined) {
                parts.push(`(${parseFilterExpression(filter.raw, params)})`);
                continue;
            }
            const column = ident(filter.column);
            if (filter.op === 'IS') {
                if (filter.value === null) parts.push(`${column} IS NULL`);
                else if (filter.value === true) parts.push(`${column} = 1`);
                else if (filter.value === false) parts.push(`${column} = 0`);
                else parts.push(`${column} IS ?`);
                continue;
            }
            if (filter.op === 'IN') {
                const values = filter.value || [];
                if (!values.length) { parts.push('1 = 0'); continue; }
                values.forEach(value => params.push(toSqlValue(value)));
                parts.push(`${column} IN (${values.map(() => '?').join(', ')})`);
                continue;
            }
            if (filter.value === null && (filter.op === '=' || filter.op === '<>')) {
                parts.push(`${column} ${filter.op === '=' ? 'IS' : 'IS NOT'} NULL`);
                continue;
            }
            params.push(toSqlValue(filter.value));
            parts.push(`${column} ${filter.op} ?`);
        }
        return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
    }

    orderSql() {
        if (!this.orders.length) return '';
        return ` ORDER BY ${this.orders.map(item => `${ident(item.column)} ${item.ascending ? 'ASC' : 'DESC'}`).join(', ')}`;
    }

    mapRow(row) {
        const result = { ...row };
        for (const column of BOOL_COLUMNS[this.table] || []) {
            if (column in result && result[column] !== null) result[column] = Boolean(result[column]);
        }
        for (const column of JSON_COLUMNS[this.table] || []) {
            if (column in result && typeof result[column] === 'string' && result[column]) {
                try { result[column] = JSON.parse(result[column]); } catch { /* se deja el texto */ }
            }
        }
        return result;
    }

    finish(rows, count) {
        const mapped = (rows || []).map(row => this.mapRow(row));
        if (this.singleMode) {
            if (mapped.length === 1) return { data: mapped[0], error: null, count };
            if (this.singleMode === 'maybe' && mapped.length === 0) return { data: null, error: null, count };
            return {
                data: null,
                error: dbError(mapped.length === 0
                    ? 'JSON object requested, but no rows were returned'
                    : 'JSON object requested, but multiple rows were returned'),
            };
        }
        return { data: mapped, error: null, count };
    }

    async run() {
        try {
            if (this.countOnly) {
                const countParams = [];
                const sql = `SELECT COUNT(*) AS total FROM ${ident(this.table)}${this.whereSql(countParams)}`;
                const [rows] = await this.client.pool.query(sql, countParams);
                return { data: null, error: null, count: Number(rows[0]?.total || 0) };
            }

            const order = this.orderSql();
            const limit = this.limitValue !== null ? ` LIMIT ${Number(this.limitValue)}` : '';
            const table = ident(this.table);
            const projection = parseColumnList(this.columns);
            const wantsReturning = this.returning;

            if (this.action === 'select') {
                const selectParams = [];
                const where = this.whereSql(selectParams);
                const [rows] = await this.client.pool.query(
                    `SELECT ${projection} FROM ${table}${where}${order}${limit}`,
                    selectParams,
                );
                return this.finish(rows);
            }

            const params = [];
            if (this.action === 'insert' || this.action === 'upsert') {
                const records = Array.isArray(this.payload) ? this.payload : [this.payload];
                if (!records.length || records.every(record => !record || !Object.keys(record).length)) {
                    return { data: null, error: dbError('No hay datos para insertar.') };
                }
                const columns = [...new Set(records.flatMap(record => Object.keys(record || {})))];
                const placeholders = records.map(record => `(${columns.map(column => {
                    const value = toSqlValue(record[column]);
                    if (value === undefined) return 'DEFAULT';
                    params.push(value);
                    return '?';
                }).join(', ')})`).join(', ');
                let sql;
                if (this.action === 'upsert' && this.options.ignoreDuplicates) {
                    sql = `INSERT IGNORE INTO ${table} (${columns.map(ident).join(', ')}) VALUES ${placeholders}`;
                } else if (this.action === 'upsert') {
                    const updates = columns
                        .filter(column => !(this.options.onConflict || '').split(',').map(c => c.trim()).includes(column))
                        .map(column => `${ident(column)} = VALUES(${ident(column)})`);
                    sql = `INSERT INTO ${table} (${columns.map(ident).join(', ')}) VALUES ${placeholders}`
                        + (updates.length ? ` ON DUPLICATE KEY UPDATE ${updates.join(', ')}` : '');
                } else {
                    sql = `INSERT INTO ${table} (${columns.map(ident).join(', ')}) VALUES ${placeholders}`;
                }
                if (wantsReturning) sql += ` RETURNING ${projection}`;
                const [result] = await this.client.pool.query(sql, params);
                if (!wantsReturning) return { data: null, error: null };
                const rows = Array.isArray(result) ? result : [];
                return this.finish(rows);
            }

            if (this.action === 'update') {
                const entries = Object.entries(this.payload || {}).filter(([, value]) => value !== undefined);
                if (!entries.length) return { data: null, error: dbError('No hay campos para actualizar.') };
                const setParams = [];
                const setSql = entries.map(([column, value]) => {
                    setParams.push(toSqlValue(value));
                    return `${ident(column)} = ?`;
                }).join(', ');
                // MariaDB no soporta UPDATE ... RETURNING: se hace en una transacción
                // y se relee con el mismo WHERE.
                const connection = await this.client.pool.getConnection();
                try {
                    await connection.beginTransaction();
                    const whereParams = [];
                    const where = this.whereSql(whereParams);
                    await connection.query(`UPDATE ${table} SET ${setSql}${where}`, [...setParams, ...whereParams]);
                    if (!wantsReturning) {
                        await connection.commit();
                        return { data: null, error: null };
                    }
                    const [rows] = await connection.query(`SELECT ${projection} FROM ${table}${where}`, whereParams);
                    await connection.commit();
                    return this.finish(rows);
                } catch (error) {
                    try { await connection.rollback(); } catch { /* sin transacción */ }
                    throw error;
                } finally {
                    connection.release();
                }
            }

            if (this.action === 'delete') {
                const deleteParams = [];
                const where = this.whereSql(deleteParams);
                const [result] = await this.client.pool.query(`DELETE FROM ${table}${where}`, deleteParams);
                return { data: null, error: null, affectedRows: result.affectedRows };
            }

            return { data: null, error: dbError('Operación no soportada.') };
        } catch (error) {
            return { data: null, error };
        }
    }

    then(resolve, reject) {
        return this.run().then(resolve, reject);
    }
}

/* ────────────────────────── Funciones RPC ────────────────────────── */

async function withTransaction(pool, work) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        try { await connection.rollback(); } catch { /* sin transacción abierta */ }
        throw error;
    } finally {
        connection.release();
    }
}

async function rpcRecordGameplayTime(pool, args) {
    const userId = args.p_user_id;
    const seconds = Number(args.p_seconds);
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30) throw dbError('INVALID_GAMEPLAY_INTERVAL');
    return withTransaction(pool, async connection => {
        const [rows] = await connection.query(
            'SELECT COALESCE(play_time_seconds, 0) AS seconds, COALESCE(gcoins, 0) AS gcoins FROM users WHERE id = ? FOR UPDATE',
            [userId],
        );
        if (!rows.length) throw dbError('USER_NOT_FOUND');
        const oldSeconds = Number(rows[0].seconds);
        const newSeconds = oldSeconds + seconds;
        const earned = (Math.floor(newSeconds / 600) - Math.floor(oldSeconds / 600)) * 50;
        const xpEarned = Math.floor(newSeconds / 60) - Math.floor(oldSeconds / 60);
        const newBalance = Number(rows[0].gcoins) + earned;
        await connection.query('UPDATE users SET play_time_seconds = ?, gcoins = ? WHERE id = ?', [newSeconds, newBalance, userId]);
        await connection.query(
            'INSERT INTO user_progression (user_id, xp) VALUES (?, ?) ON DUPLICATE KEY UPDATE xp = xp + VALUES(xp), updated_at = NOW()',
            [userId, xpEarned],
        );
        const [xpRows] = await connection.query('SELECT xp FROM user_progression WHERE user_id = ?', [userId]);
        return {
            gcoins: newBalance,
            play_time_seconds: newSeconds,
            gcoins_earned: earned,
            xp: Number(xpRows[0]?.xp || 0),
            xp_earned: xpEarned,
        };
    });
}

async function rpcClaimDailyGcoins(pool, args) {
    const userId = args.p_user_id;
    return withTransaction(pool, async connection => {
        const [rows] = await connection.query(
            'SELECT last_daily_reward_at, COALESCE(gcoins, 0) AS gcoins FROM users WHERE id = ? FOR UPDATE',
            [userId],
        );
        if (!rows.length) throw dbError('USER_NOT_FOUND');
        const last = rows[0].last_daily_reward_at;
        if (last && Date.now() - new Date(last).getTime() < 24 * 60 * 60 * 1000) {
            throw dbError('DAILY_REWARD_COOLDOWN');
        }
        const balance = Number(rows[0].gcoins) + 50;
        await connection.query('UPDATE users SET gcoins = ?, last_daily_reward_at = NOW() WHERE id = ?', [balance, userId]);
        return {
            prize: 50,
            new_balance: balance,
            next_reward_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        };
    });
}

async function rpcSpinGcoinsRoulette(pool, args) {
    const userId = args.p_user_id;
    const prize = Number(args.p_prize);
    if (![0, 50, 100, 250].includes(prize)) throw dbError('INVALID_ROULETTE_PRIZE');
    return withTransaction(pool, async connection => {
        const [result] = await connection.query(
            'UPDATE users SET gcoins = COALESCE(gcoins, 0) - 100 + ? WHERE id = ? AND COALESCE(gcoins, 0) >= 100',
            [prize, userId],
        );
        if (!result.affectedRows) throw dbError('INSUFFICIENT_GCOINS');
        const [rows] = await connection.query('SELECT gcoins FROM users WHERE id = ?', [userId]);
        return { new_balance: Number(rows[0].gcoins) };
    });
}

async function rpcPurchaseShopCosmetic(pool, args) {
    const userId = args.p_user_id;
    const itemId = args.p_item_id;
    return withTransaction(pool, async connection => {
        const [items] = await connection.query(
            'SELECT price FROM cosmetic_catalog WHERE item_id = ? AND enabled = 1',
            [itemId],
        );
        if (!items.length) throw dbError('INVALID_COSMETIC');
        const price = Number(items[0].price);
        const [owned] = await connection.query(
            'SELECT 1 FROM user_cosmetics WHERE user_id = ? AND item_id = ?',
            [userId, itemId],
        );
        if (owned.length) throw dbError('COSMETIC_ALREADY_OWNED');
        const [result] = await connection.query(
            'UPDATE users SET gcoins = COALESCE(gcoins, 0) - ? WHERE id = ? AND COALESCE(gcoins, 0) >= ?',
            [price, userId, price],
        );
        if (!result.affectedRows) throw dbError('INSUFFICIENT_GCOINS');
        await connection.query(
            "INSERT INTO user_cosmetics (user_id, item_id, item_type, source) SELECT ?, item_id, type, 'shop' FROM cosmetic_catalog WHERE item_id = ?",
            [userId, itemId],
        );
        const [rows] = await connection.query('SELECT gcoins FROM users WHERE id = ?', [userId]);
        return { gcoins: Number(rows[0].gcoins), item_id: itemId, price };
    });
}

async function rpcClaimLevelCosmetic(pool, args) {
    const userId = args.p_user_id;
    const level = Number(args.p_level);
    const itemId = args.p_item_id;
    if (!Number.isInteger(level) || level < 5 || level % 5 !== 0) throw dbError('INVALID_REWARD_LEVEL');
    return withTransaction(pool, async connection => {
        const [items] = await connection.query(
            'SELECT type FROM cosmetic_catalog WHERE item_id = ? AND enabled = 1',
            [itemId],
        );
        if (!items.length) throw dbError('INVALID_COSMETIC');
        await connection.query('INSERT IGNORE INTO user_progression (user_id, xp) VALUES (?, 0)', [userId]);
        const [progress] = await connection.query('SELECT xp FROM user_progression WHERE user_id = ? FOR UPDATE', [userId]);
        const totalXp = Number(progress[0]?.xp || 0);
        const currentLevel = Math.floor(totalXp / 100) + 1;
        if (currentLevel < level) throw dbError('LEVEL_REWARD_NOT_EARNED');
        const [owned] = await connection.query(
            'SELECT 1 FROM user_cosmetics WHERE user_id = ? AND item_id = ?',
            [userId, itemId],
        );
        if (owned.length) throw dbError('COSMETIC_ALREADY_OWNED');
        await connection.query(
            'INSERT INTO user_level_reward_claims (user_id, level, item_id) VALUES (?, ?, ?)',
            [userId, level, itemId],
        );
        await connection.query(
            "INSERT INTO user_cosmetics (user_id, item_id, item_type, source) VALUES (?, ?, ?, 'level_reward')",
            [userId, itemId, items[0].type],
        );
        const [claims] = await connection.query(
            'SELECT level FROM user_level_reward_claims WHERE user_id = ? ORDER BY level',
            [userId],
        );
        return {
            xp: totalXp,
            level: currentLevel,
            reward_level: level,
            item_id: itemId,
            claimed_reward_levels: claims.map(row => Number(row.level)),
        };
    });
}

async function rpcSetUserEquippedCosmetic(pool, args) {
    const userId = args.p_user_id;
    const type = args.p_type;
    const itemId = args.p_item_id || null;
    if (!['bubble', 'nametag', 'badge'].includes(type)) throw dbError('INVALID_COSMETIC_TYPE');
    return withTransaction(pool, async connection => {
        if (itemId) {
            const [rows] = await connection.query(
                `SELECT owned.item_type
                   FROM cosmetic_catalog AS catalog
                   JOIN user_cosmetics AS owned
                     ON owned.item_id = catalog.item_id AND owned.item_type = catalog.type
                  WHERE owned.user_id = ? AND catalog.item_id = ? AND catalog.enabled = 1`,
                [userId, itemId],
            );
            if (!rows.length) throw dbError('COSMETIC_NOT_OWNED');
            if (rows[0].item_type !== type) throw dbError('INVALID_COSMETIC_TYPE');
        }
        await connection.query(
            'UPDATE user_cosmetics SET equipped = 0 WHERE user_id = ? AND item_type = ? AND equipped = 1',
            [userId, type],
        );
        if (itemId) {
            await connection.query(
                'UPDATE user_cosmetics SET equipped = 1 WHERE user_id = ? AND item_id = ?',
                [userId, itemId],
            );
        }
        return { type, item_id: itemId };
    });
}

const RPC_HANDLERS = {
    record_gameplay_time: rpcRecordGameplayTime,
    claim_daily_gcoins: rpcClaimDailyGcoins,
    spin_gcoins_roulette: rpcSpinGcoinsRoulette,
    purchase_shop_cosmetic: rpcPurchaseShopCosmetic,
    claim_level_cosmetic: rpcClaimLevelCosmetic,
    set_user_equipped_cosmetic: rpcSetUserEquippedCosmetic,
};

/* ────────────────────────── Almacenamiento ────────────────────────── */

function createStorage(panelUrl, apiKey) {
    const uploadedUrls = new Map();
    const base = String(panelUrl || '').replace(/\/+$/, '');

    return {
        from(bucket) {
            return {
                async upload(objectPath, buffer, options = {}) {
                    if (!base || !apiKey) {
                        return { data: null, error: dbError('El almacenamiento de medios no está configurado.') };
                    }
                    try {
                        const url = `${base}/api/v1/media?filename=${encodeURIComponent(`${bucket}/${objectPath}`)}`;
                        const response = await fetch(url, {
                            method: 'POST',
                            headers: {
                                'x-api-key': apiKey,
                                'content-type': options.contentType || 'application/octet-stream',
                            },
                            body: buffer,
                        });
                        const body = await response.json().catch(() => ({}));
                        if (!response.ok) {
                            return { data: null, error: dbError(body.detail || `No se pudo subir el archivo (${response.status}).`) };
                        }
                        uploadedUrls.set(`${bucket}/${objectPath}`, body.url);
                        return { data: { path: objectPath }, error: null };
                    } catch (error) {
                        return { data: null, error };
                    }
                },
                getPublicUrl(objectPath) {
                    const key = `${bucket}/${objectPath}`;
                    return { data: { publicUrl: uploadedUrls.get(key) || `${base}/media/${objectPath}` } };
                },
            };
        },
    };
}

/* ────────────────────────── Cliente ────────────────────────── */

function createClient(options = {}) {
    const pool = mysql.createPool({
        host: options.host || process.env.DB_HOST || '127.0.0.1',
        port: Number(options.port || process.env.DB_PORT || 3306),
        user: options.user || process.env.DB_USER || 'zyrovent',
        password: options.password ?? process.env.DB_PASSWORD ?? '',
        database: options.database || process.env.DB_NAME || 'glauncher',
        waitForConnections: true,
        connectionLimit: Number(options.connectionLimit || 10),
        charset: 'utf8mb4',
        timezone: 'Z',
    });

    const client = {
        pool,
        from(table) { return new QueryBuilder(client, table); },
        async rpc(name, args = {}) {
            const handler = RPC_HANDLERS[name];
            if (!handler) return { data: null, error: dbError(`Función no soportada: ${name}`) };
            try {
                const data = await handler(pool, args);
                return { data, error: null };
            } catch (error) {
                return { data: null, error };
            }
        },
        storage: createStorage(options.panelUrl || process.env.PANEL_URL, options.panelApiKey || process.env.PANEL_API_KEY),
        async close() { await pool.end(); },
    };

    return client;
}

module.exports = { createClient };
