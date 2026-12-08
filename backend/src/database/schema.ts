import { mysqlTable, varchar, datetime, int, decimal, mysqlEnum, text, json, boolean, date } from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

// Tabelas principais
export const users = mysqlTable('users', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  password: varchar('password', { length: 255 }).notNull(),
  role: mysqlEnum('role', ['admin', 'seller']).notNull().default('seller'),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime("deleted_at"),
  resetToken: varchar("reset_token", { length: 255 }),
  resetTokenExpires: datetime("reset_token_expires"),
  allowedTabs: json('allowed_tabs').$type<string[]>(),
});

export const customers = mysqlTable('customers', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  phone: varchar('phone', { length: 20 }).notNull().unique(),
  cpf: varchar('cpf', { length: 14 }).notNull().unique(),
  email: varchar('email', { length: 255 }),
  cep: varchar('cep', { length: 9 }),
  addressStreet: varchar('address_street', { length: 255 }),
  addressNumber: varchar('address_number', { length: 20 }),
  addressNeighborhood: varchar('address_neighborhood', { length: 255 }),
  addressCity: varchar('address_city', { length: 255 }),
  addressState: varchar('address_state', { length: 2 }),
  addressComplement: varchar('address_complement', { length: 255 }),
  ref1Name: varchar('ref1_name', { length: 100 }),
  ref1Phone: varchar('ref1_phone', { length: 20 }),
  ref1Relationship: varchar('ref1_relationship', { length: 100 }),
  ref2Name: varchar('ref2_name', { length: 100 }),
  ref2Phone: varchar('ref2_phone', { length: 20 }),
  ref2Relationship: varchar('ref2_relationship', { length: 100 }),
  ref3Name: varchar('ref3_name', { length: 100 }),
  ref3Phone: varchar('ref3_phone', { length: 20 }),
  ref3Relationship: varchar('ref3_relationship', { length: 100 }),
  // photo_file (LONGBLOB) intentionally excluded — handled via raw SQL only to prevent SELECT * loading binaries
  photoMimetype: varchar('photo_mimetype', { length: 100 }),
  photoSize: int('photo_size'),
  photoUploadedAt: datetime('photo_uploaded_at'),
  birthDate: date('birth_date'),
  customerStatus: varchar('customer_status', { length: 20 }).notNull().default('normal'),
  inLegalProcess: boolean('in_legal_process').notNull().default(false),
  legalProcessAt: datetime('legal_process_at'),
  legalProcessBy: varchar('legal_process_by', { length: 36 }),
  originAdReferralId: varchar('origin_ad_referral_id', { length: 36 }),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const products = mysqlTable("products", {
  id: varchar("id", { length: 36 }).primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  sku: varchar("sku", { length: 50 }).unique(),
  category: varchar("category", { length: 100 }),
  description: varchar("description", { length: 255 }),
  quantity: int("quantity").notNull().default(0),
  price: decimal("price", { precision: 10, scale: 2 }).notNull(),
  priceCash: decimal("price_cash", { precision: 10, scale: 2 }),
  priceCard1x: decimal("price_card_1x", { precision: 10, scale: 2 }),
  priceCardInstallment: decimal("price_card_installment", { precision: 10, scale: 2 }),
  minStockLevel: int("min_stock_level").notNull().default(0),
  cost: decimal("cost", { precision: 10, scale: 2 }),
  isKit: boolean("is_kit").notNull().default(false),
  createdAt: datetime("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime("updated_at").notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime("deleted_at"),
});

export const kitComponents = mysqlTable("kit_components", {
  id: varchar("id", { length: 36 }).primaryKey(),
  kitProductId: varchar("kit_product_id", { length: 36 }).notNull(),
  componentProductId: varchar("component_product_id", { length: 36 }).notNull(),
  quantity: int("quantity").notNull().default(1),
  createdAt: datetime("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime("updated_at").notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime("deleted_at"),
});

export const sales = mysqlTable("sales", {
  id: varchar('id', { length: 36 }).primaryKey(),
  saleNumber: varchar('sale_number', { length: 20 }).notNull().unique(),
  customerId: varchar('customer_id', { length: 36 }).notNull(),
  userId: varchar('user_id', { length: 36 }).notNull(),
  paymentMethod: mysqlEnum('payment_method', ['cash', 'credit_card', 'installment']).notNull(),
  totalAmount: decimal('total_amount', { precision: 10, scale: 2 }).notNull(),
  saleDate: datetime('sale_date').notNull().default(sql`CURRENT_TIMESTAMP`),
  installmentsCount: int('installments_count'),
  isImported: boolean('is_imported').notNull().default(false),
  sellerId: varchar('seller_id', { length: 36 }),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const saleItems = mysqlTable('sale_items', {
  id: varchar('id', { length: 36 }).primaryKey(),
  saleId: varchar('sale_id', { length: 36 }).notNull(),
  productId: varchar('product_id', { length: 36 }).notNull(),
  quantity: int('quantity').notNull(),
  unitPrice: decimal('unit_price', { precision: 10, scale: 2 }).notNull(),
  originalUnitPrice: decimal('original_unit_price', { precision: 10, scale: 2 }),
  totalPrice: decimal('total_price', { precision: 10, scale: 2 }).notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
});

export const installments = mysqlTable('installments', {
  id: varchar('id', { length: 36 }).primaryKey(),
  saleId: varchar('sale_id', { length: 36 }).notNull(),
  customerId: varchar('customer_id', { length: 36 }).notNull(),
  installmentNumber: int('installment_number').notNull(),
  dueDate: datetime('due_date').notNull(),
  originalAmount: decimal('original_amount', { precision: 10, scale: 2 }).notNull(),
  paidAmount: decimal('paid_amount', { precision: 10, scale: 2 }).notNull().default('0.00'),
  paymentDate: datetime('payment_date'),
  status: mysqlEnum('status', ['pending', 'paid', 'overdue', 'canceled', 'partial']).notNull().default('pending'),
  renegotiationId: varchar('renegotiation_id', { length: 36 }),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const messages = mysqlTable('messages', {
  id: varchar('id', { length: 36 }).primaryKey(),
  metaMessageId: varchar('meta_message_id', { length: 255 }).unique(),
  customerId: varchar('customer_id', { length: 36 }),
  fromPhone: varchar('from_phone', { length: 20 }).notNull(),
  toPhone: varchar('to_phone', { length: 20 }).notNull(),
  type: mysqlEnum('type', ['text', 'template', 'image', 'audio', 'video', 'document', 'unknown', 'unsupported', 'sticker']).notNull(),
  content: text('content'),
  mediaId: varchar('media_id', { length: 255 }),
  mediaFilename: varchar('media_filename', { length: 500 }),
  direction: mysqlEnum('direction', ['inbound', 'outbound']).notNull(),
  status: mysqlEnum('status', ['sent', 'delivered', 'read', 'failed', 'received']).notNull().default('received'),
  tag: mysqlEnum('tag', ['cobrança', 'lead', 'suporte', 'none', 'pago']).notNull().default('none'),
  notes: text('notes'),
  errorCode: varchar('error_code', { length: 10 }),
  errorMessage: text('error_message'),
  // Preenchido só em envio manual pela tela de Mensagens (usuário logado).
  // NULL = envio automático (régua, PIX, confirmações, cron). 'LEGADO' = manual anterior à coluna.
  sentByUserId: varchar('sent_by_user_id', { length: 36 }),
  timestamp: datetime('timestamp').notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const renegotiations = mysqlTable('renegotiations', {
  id: varchar('id', { length: 36 }).primaryKey(),
  renNumber: varchar('ren_number', { length: 20 }).notNull().unique(),
  customerId: varchar('customer_id', { length: 36 }).notNull(),
  originalAmount: decimal('original_amount', { precision: 10, scale: 2 }).notNull(),
  newAmount: decimal('new_amount', { precision: 10, scale: 2 }).notNull(),
  discount: decimal('discount', { precision: 10, scale: 2 }).notNull().default('0.00'),
  installmentsCount: int('installments_count').notNull(),
  createdBy: varchar('created_by', { length: 36 }).notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
});

export const conversations = mysqlTable('conversations', {
  phone: varchar('phone', { length: 20 }).primaryKey(),
  tag: varchar('tag', { length: 50 }).notNull().default('none'),
  tagChangedAt: datetime('tag_changed_at'),
  lostReason: varchar('lost_reason', { length: 255 }),
  closedSaleId: varchar('closed_sale_id', { length: 36 }),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
});

// Chegadas via anúncio Click-to-WhatsApp (referral da Meta). Uma linha por chegada.
// is_first_touch = 1 marca a origem do contato; a unicidade por telefone é garantida
// no banco pela coluna gerada first_touch_phone + UNIQUE (não mapeada aqui).
// Cópia das mídias de WhatsApp (enviadas e recebidas) — a Meta só guarda ~30 dias.
// `data` (LONGBLOB) fica de fora de propósito: lido/gravado só por SQL cru no
// MessageMediaRepository, para nenhum SELECT carregar binário sem querer.
export const messageMedia = mysqlTable('message_media', {
  id: varchar('id', { length: 36 }).primaryKey(),
  messageId: varchar('message_id', { length: 36 }).notNull(),
  mediaId: varchar('media_id', { length: 255 }).notNull().unique(),
  mimeType: varchar('mime_type', { length: 100 }).notNull(),
  sizeBytes: int('size_bytes').notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const adReferrals = mysqlTable('ad_referrals', {
  id: varchar('id', { length: 36 }).primaryKey(),
  phone: varchar('phone', { length: 20 }).notNull(),
  customerId: varchar('customer_id', { length: 36 }),
  metaMessageId: varchar('meta_message_id', { length: 255 }).notNull().unique(),
  sourceType: varchar('source_type', { length: 20 }).notNull(),
  sourceId: varchar('source_id', { length: 64 }),
  headline: varchar('headline', { length: 500 }),
  body: text('body'),
  sourceUrl: varchar('source_url', { length: 1000 }),
  ctwaClid: varchar('ctwa_clid', { length: 255 }),
  contactName: varchar('contact_name', { length: 255 }),
  isFirstTouch: boolean('is_first_touch').notNull().default(false),
  // 1 = o telefone já era de cliente cadastrado quando chegou pelo anúncio
  wasCustomer: boolean('was_customer').notNull().default(false),
  arrivedAt: datetime('arrived_at').notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const auditLogs = mysqlTable('audit_logs', {
  id: varchar('id', { length: 36 }).primaryKey(),
  userId: varchar('user_id', { length: 36 }).notNull(),
  action: varchar('action', { length: 255 }).notNull(),
  entityType: varchar('entity_type', { length: 255 }).notNull(),
  entityId: varchar('entity_id', { length: 36 }).notNull(),
  oldValue: json('old_value'),
  newValue: json('new_value'),
  ipAddress: varchar('ip_address', { length: 45 }),
  timestamp: datetime('timestamp').notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const settings = mysqlTable('settings', {
  id: varchar('id', { length: 36 }).primaryKey(),
  key: varchar('key', { length: 255 }).notNull().unique(),
  value: text('value').notNull(),
  description: text('description'),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
});

export const saleSequence = mysqlTable('sale_sequence', {
  id: int('id').primaryKey().autoincrement(),
  currentNumber: int('current_number').notNull().default(0),
  prefix: varchar('prefix', { length: 10 }).notNull().default('VEN-'),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
});

export const deliveries = mysqlTable('deliveries', {
  id: varchar('id', { length: 36 }).primaryKey(),
  saleId: varchar('sale_id', { length: 36 }).notNull(),
  customerId: varchar('customer_id', { length: 36 }).notNull(),
  status: mysqlEnum('status', ['pending', 'delivered']).notNull().default('pending'),
  deliveryType: mysqlEnum('delivery_type', ['com_montagem', 'sem_montagem']),
  deliveredAt: datetime('delivered_at'),
  deliveredBy: varchar('delivered_by', { length: 36 }),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const sellers = mysqlTable('sellers', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const payableRecurrences = mysqlTable('payable_recurrences', {
  id: varchar('id', { length: 36 }).primaryKey(),
  description: varchar('description', { length: 255 }).notNull(),
  category: mysqlEnum('category', ['fixas', 'fornecedores', 'salarios', 'impostos', 'outras']).notNull(),
  amount: decimal('amount', { precision: 10, scale: 2 }),
  isVariable: boolean('is_variable').notNull().default(false),
  dueDay: int('due_day').notNull(),
  active: boolean('active').notNull().default(true),
  notes: text('notes'),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const payables = mysqlTable('payables', {
  id: varchar('id', { length: 36 }).primaryKey(),
  recurrenceId: varchar('recurrence_id', { length: 36 }),
  installmentGroupId: varchar('installment_group_id', { length: 36 }),
  description: varchar('description', { length: 255 }).notNull(),
  category: mysqlEnum('category', ['fixas', 'fornecedores', 'salarios', 'impostos', 'outras']).notNull(),
  amount: decimal('amount', { precision: 10, scale: 2 }),
  dueDate: datetime('due_date').notNull(),
  status: mysqlEnum('status', ['pending', 'paid']).notNull().default('pending'),
  paidAt: datetime('paid_at'),
  paidAmount: decimal('paid_amount', { precision: 10, scale: 2 }),
  notes: text('notes'),
  createdBy: varchar('created_by', { length: 36 }),
  // boleto_file (LONGBLOB) intentionally excluded — handled via raw SQL only to prevent SELECT * loading binaries
  boletoFilename: varchar('boleto_filename', { length: 255 }),
  boletoMimetype: varchar('boleto_mimetype', { length: 100 }),
  boletoSize: int('boleto_size'),
  boletoUploadedAt: datetime('boleto_uploaded_at'),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const nfImports = mysqlTable('nf_imports', {
  id: varchar('id', { length: 36 }).primaryKey(),
  filename: varchar('filename', { length: 255 }).notNull(),
  accessKey: varchar('access_key', { length: 44 }),        // chave de acesso NF-e (44 dígitos) — deduplicação
  nfNumber: varchar('nf_number', { length: 50 }),
  nfSeries: varchar('nf_series', { length: 5 }),
  supplierCnpj: varchar('supplier_cnpj', { length: 20 }),
  supplierName: varchar('supplier_name', { length: 255 }),
  nfDate: varchar('nf_date', { length: 10 }),
  totalProducts: decimal('total_products', { precision: 12, scale: 2 }),
  status: mysqlEnum('status', ['pending', 'confirmed', 'cancelled']).notNull().default('pending'),
  importedBy: varchar('imported_by', { length: 36 }).notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const nfImportItems = mysqlTable('nf_import_items', {
  id: varchar('id', { length: 36 }).primaryKey(),
  nfImportId: varchar('nf_import_id', { length: 36 }).notNull(),
  supplierCode: varchar('supplier_code', { length: 100 }),
  supplierDescription: text('supplier_description'),
  ncm: varchar('ncm', { length: 10 }),
  quantity: decimal('quantity', { precision: 12, scale: 4 }).notNull(),
  unitCost: decimal('unit_cost', { precision: 12, scale: 4 }).notNull(),
  totalCost: decimal('total_cost', { precision: 12, scale: 2 }).notNull(),
  productId: varchar('product_id', { length: 36 }),
  wasNew: int('was_new').notNull().default(0),               // 1 se o produto foi criado nesta importação
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  deletedAt: datetime('deleted_at'),
});

export const supplierProductMap = mysqlTable('supplier_product_map', {
  id: varchar('id', { length: 36 }).primaryKey(),
  supplierCnpj: varchar('supplier_cnpj', { length: 20 }).notNull(),   // UNIQUE KEY composta com supplierCode
  supplierCode: varchar('supplier_code', { length: 100 }).notNull(),
  supplierDescription: varchar('supplier_description', { length: 500 }),
  productId: varchar('product_id', { length: 36 }).notNull(),
  createdAt: datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
});

export const holidays = mysqlTable('holidays', {
  id:          varchar('id', { length: 36 }).primaryKey(),
  date:        date('date').notNull().unique(),
  description: varchar('description', { length: 100 }).notNull(),
  createdAt:   datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt:   datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt:   datetime('deleted_at'),
});

export const externalSellers = mysqlTable('external_sellers', {
  id:                  varchar('id', { length: 36 }).primaryKey(),
  name:                varchar('name', { length: 255 }).notNull(),
  code:                varchar('code', { length: 20 }).notNull().unique(),
  active:              boolean('active').notNull().default(true),
  canScheduleSameDay:  boolean('can_schedule_same_day').notNull().default(false),
  createdAt:           datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt:           datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt:           datetime('deleted_at'),
});

export const deliverySchedule = mysqlTable('delivery_schedule', {
  id:               varchar('id', { length: 36 }).primaryKey(),
  date:             date('date').notNull(),
  time:             varchar('time', { length: 5 }).notNull(),
  externalSellerId: varchar('external_seller_id', { length: 36 }).notNull(),
  customerName:     varchar('customer_name', { length: 255 }).notNull(),
  city:             varchar('city', { length: 100 }).notNull(),
  status:           mysqlEnum('status', ['reserved', 'released']).notNull().default('reserved'),
  createdAt:        datetime('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt:        datetime('updated_at').notNull().default(sql`CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`),
  deletedAt:        datetime('deleted_at'),
  // active_slot é coluna GERADA pelo MySQL (STORED) — não incluída aqui,
  // pois é gerenciada pelo banco e nunca escrita diretamente pelo ORM
});
