import { getDatabase } from "../database";
import type { Customer } from "../types/database";

export interface CustomerInput {
  name: string;
  phone?: string | null;
  address?: string | null;
  notes?: string | null;
}

export async function createCustomer(input: CustomerInput) {
  const db = await getDatabase();

  const name = input.name.trim();

  if (!name) {
    throw new Error("Nama pelanggan wajib diisi");
  }

  const result = await db.runAsync(
    `INSERT INTO customers (name, phone, address, notes)
     VALUES (?, ?, ?, ?)`,
    name,
    input.phone?.trim() || null,
    input.address?.trim() || null,
    input.notes?.trim() || null,
  );

  return getCustomerById(result.lastInsertRowId);
}

export async function getCustomerById(id: number) {
  const db = await getDatabase();

  return db.getFirstAsync<Customer>(
    `SELECT *
     FROM customers
     WHERE id = ? AND deleted_at IS NULL`,
    id,
  );
}

/**
 * Cek apakah pelanggan dengan nama (case-insensitive) DAN nomor HP persis sudah ada.
 * Jika nama sama tetapi nomor berbeda, mengembalikan null (tetap valid sebagai pelanggan baru).
 */
export async function findDuplicateCustomerByNameAndPhone(
  name: string,
  phone?: string | null,
  dbInstance?: any,
): Promise<Customer | null> {
  const trimmedName = name.trim();
  const trimmedPhone = phone?.trim() || null;

  if (!trimmedName || !trimmedPhone) {
    return null;
  }

  const db = dbInstance ?? (await getDatabase());
  const existing = await db.getFirstAsync(
    `SELECT * FROM customers
     WHERE deleted_at IS NULL
       AND LOWER(TRIM(name)) = LOWER(?)
       AND TRIM(COALESCE(phone, '')) = ?
     LIMIT 1`,
    trimmedName,
    trimmedPhone,
  );

  return (existing as Customer) ?? null;
}

/**
 * Cari pelanggan yang persis cocok (nama dan nomor), atau buat baru jika belum ada.
 * Jika nama sama namun nomor berbeda, akan tetap dibuatkan pelanggan baru.
 */
export async function findOrCreateCustomer(
  name: string,
  phone?: string | null,
  dbInstance?: any,
): Promise<Customer> {
  const db = dbInstance ?? (await getDatabase());
  const trimmedName = name.trim();
  const trimmedPhone = phone?.trim() || null;

  if (!trimmedName) {
    throw new Error("Nama pelanggan wajib diisi");
  }

  // 1. Jika nomor diisi, hanya cocokkan bila nama DAN nomor sama persis
  if (trimmedPhone) {
    const exactMatch = await findDuplicateCustomerByNameAndPhone(
      trimmedName,
      trimmedPhone,
      db,
    );
    if (exactMatch) return exactMatch;
  } else {
    // 2. Jika nomor kosong, hanya cocokkan pelanggan tanpa nomor dengan nama yang sama
    const existingWithoutPhone = await db.getFirstAsync(
      `SELECT * FROM customers
       WHERE deleted_at IS NULL
         AND name = ? COLLATE NOCASE
         AND (phone IS NULL OR TRIM(phone) = '')
       LIMIT 1`,
      trimmedName,
    );
    if (existingWithoutPhone) return existingWithoutPhone as Customer;
  }

  // 3. Buat baru jika belum ada (termasuk jika nama sama tetapi nomor berbeda)
  const result = await db.runAsync(
    `INSERT INTO customers (name, phone) VALUES (?, ?)`,
    trimmedName,
    trimmedPhone,
  );

  const created = await db.getFirstAsync(
    `SELECT * FROM customers WHERE id = ?`,
    result.lastInsertRowId,
  );
  return created as Customer;
}

/** Escape karakter wildcard LIKE (% _ \\) agar input user dicari apa adanya. */
function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Bangun klausa WHERE. Tanpa kata kunci, tidak ada LIKE sama sekali
 * sehingga SQLite cukup memakai partial index (idx_customers_active_id).
 */
function buildCustomerFilter(search: string) {
  if (!search) {
    return { where: "deleted_at IS NULL", params: [] as string[] };
  }

  const contains = `%${escapeLike(search)}%`;

  return {
    where: `deleted_at IS NULL
       AND (name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')`,
    params: [contains, contains],
  };
}

export async function getCustomers(options?: {
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const db = await getDatabase();

  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const offset = Math.max(options?.offset ?? 0, 0);
  const search = options?.search?.trim() ?? "";
  const filter = buildCustomerFilter(search);

  return db.getAllAsync<Customer>(
    `SELECT *
     FROM customers
     WHERE ${filter.where}
     ORDER BY id DESC
     LIMIT ? OFFSET ?`,
    ...filter.params,
    limit,
    offset,
  );
}

export interface CustomerPage {
  rows: Customer[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * Pencarian pelanggan berhalaman untuk pemilih di form order.
 * - Hanya mengambil `pageSize` baris (default 5), bukan seluruh tabel.
 * - Dengan kata kunci: nama yang diawali kata kunci tampil lebih dulu,
 *   lalu urut nama A-Z; tanpa kata kunci: pelanggan terbaru dulu.
 * - Halaman di luar jangkauan (mis. data terhapus) otomatis dikoreksi.
 */
export async function searchCustomers(options?: {
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<CustomerPage> {
  const db = await getDatabase();

  const pageSize = Math.min(Math.max(options?.pageSize ?? 5, 1), 50);
  const requestedPage = Math.max(options?.page ?? 0, 0);
  const search = (options?.search ?? "").replace(/\s+/g, " ").trim();
  const filter = buildCustomerFilter(search);

  const runPageQuery = async (offset: number) => {
    if (search) {
      return db.getAllAsync<Customer & { total_count: number }>(
        `SELECT *, COUNT(*) OVER() AS total_count
         FROM customers
         WHERE ${filter.where}
         ORDER BY
           CASE WHEN name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
           name COLLATE NOCASE ASC,
           id DESC
         LIMIT ? OFFSET ?`,
        ...filter.params,
        `${escapeLike(search)}%`,
        pageSize,
        offset,
      );
    }

    return db.getAllAsync<Customer & { total_count: number }>(
      `SELECT *, COUNT(*) OVER() AS total_count
       FROM customers
       WHERE ${filter.where}
       ORDER BY id DESC
       LIMIT ? OFFSET ?`,
      pageSize,
      offset,
    );
  };

  let page = requestedPage;
  let rawRows = await runPageQuery(page * pageSize);

  let total = rawRows.length > 0 ? Number(rawRows[0].total_count) : 0;

  if (rawRows.length === 0 && page > 0) {
    const countRow = await db.getFirstAsync<{ total: number }>(
      `SELECT COUNT(*) AS total FROM customers WHERE ${filter.where}`,
      ...filter.params,
    );
    total = countRow?.total ?? 0;
    const maxPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(requestedPage, maxPages - 1);
    if (total > 0) {
      rawRows = await runPageQuery(page * pageSize);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rows: Customer[] = rawRows.map(({ total_count: _totalCount, ...customer }) => customer);

  return { rows, total, page, pageSize, totalPages };
}

export async function updateCustomer(id: number, input: CustomerInput) {
  const db = await getDatabase();

  if (!input.name.trim()) {
    throw new Error("Nama pelanggan wajib diisi");
  }

  const result = await db.runAsync(
    `UPDATE customers
     SET name = ?,
         phone = ?,
         address = ?,
         notes = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND deleted_at IS NULL`,
    input.name.trim(),
    input.phone?.trim() || null,
    input.address?.trim() || null,
    input.notes?.trim() || null,
    id,
  );

  if (result.changes === 0) {
    throw new Error("Pelanggan tidak ditemukan");
  }

  return getCustomerById(id);
}

export async function deleteCustomer(id: number) {
  const db = await getDatabase();

  const result = await db.runAsync(
    `UPDATE customers
     SET deleted_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND deleted_at IS NULL`,
    id,
  );

  if (result.changes === 0) {
    throw new Error("Pelanggan tidak ditemukan");
  }

  return true;
}

export async function countCustomers() {
  const db = await getDatabase();

  const result = await db.getFirstAsync<{ total: number }>(
    `SELECT COUNT(*) AS total
     FROM customers
     WHERE deleted_at IS NULL`,
  );

  return result?.total ?? 0;
}
