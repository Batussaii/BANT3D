const express = require("express");
const path = require("path");
const fs = require("fs");
const https = require("https");
const crypto = require("crypto");
const multer = require("multer");
const nodemailer = require("nodemailer");
const paypal = require("@paypal/checkout-server-sdk");
const stripeFactory = require("stripe");
const XLSX = require("xlsx");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 8080;

const dashboardDataDir = process.env.DASHBOARD_DATA_DIR
  ? path.resolve(process.env.DASHBOARD_DATA_DIR)
  : path.join(__dirname, "data");
const uploadDir = process.env.DASHBOARD_UPLOAD_DIR
  ? path.resolve(process.env.DASHBOARD_UPLOAD_DIR)
  : path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const dashboardUploadDir = path.join(uploadDir, "dashboard");
if (!fs.existsSync(dashboardUploadDir)) {
  fs.mkdirSync(dashboardUploadDir, { recursive: true });
}
if (!fs.existsSync(dashboardDataDir)) {
  fs.mkdirSync(dashboardDataDir, { recursive: true });
}
const dashboardDbPath = path.join(dashboardDataDir, "dashboard-db.json");
const dashboardAuthUser = process.env.DASHBOARD_USER || "Bant3DAdmin";
const dashboardAuthPass = process.env.DASHBOARD_PASS || "BertyBant3D";
const dashboardSessionSecret =
  process.env.DASHBOARD_SESSION_SECRET ||
  `${dashboardAuthUser}:${dashboardAuthPass}:bant3d-session`;
const DASHBOARD_COOKIE = "bant3d_dash";
const DASHBOARD_SESSION_DAYS = 30;

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 10 * 1024 * 1024 },
});
const dashboardImageUpload = multer({
  storage: multer.diskStorage({
    destination: dashboardUploadDir,
    filename: (_req, file, cb) => {
      const safeName = file.originalname.replace(/[^\w.-]/g, "_");
      cb(null, `${Date.now()}-${safeName}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
});
const dashboardBackupUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

app.use(express.static(path.join(__dirname)));
app.use("/uploads", express.static(uploadDir));

const buildTransporter = () => {
  const {
    SMTP_HOST,
    SMTP_PORT,
    SMTP_USER,
    SMTP_PASS,
    SMTP_FROM,
  } = process.env;

  if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) {
    return null;
  }

  return nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT),
    secure: Number(SMTP_PORT) === 465,
    auth: {
      user: SMTP_USER,
      pass: SMTP_PASS,
    },
  });
};

const getRecipient = () => process.env.SMTP_TO || "InfoBant3d@gmail.com";
const DEFAULT_CURRENCY = process.env.CHECKOUT_CURRENCY || "EUR";
const stripe =
  process.env.STRIPE_SECRET_KEY && process.env.STRIPE_SECRET_KEY !== "changeme"
    ? stripeFactory(process.env.STRIPE_SECRET_KEY)
    : null;

const buildPayPalClient = () => {
  const clientId = process.env.PAYPAL_CLIENT_ID;
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const env = process.env.PAYPAL_ENV === "live";
  const environment = env
    ? new paypal.core.LiveEnvironment(clientId, clientSecret)
    : new paypal.core.SandboxEnvironment(clientId, clientSecret);
  return new paypal.core.PayPalHttpClient(environment);
};

const getBaseUrl = (req) => `${req.protocol}://${req.get("host")}`;

const normalizeItems = (items) => {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => ({
      name: typeof item?.name === "string" ? item.name.trim() : "",
      description: typeof item?.description === "string" ? item.description.trim() : "",
      price: Number(item?.price) || 0,
      qty: Number(item?.qty) || 0,
    }))
    .filter((item) => item.name && item.price > 0 && item.qty > 0);
};

const processedPayments = new Set();
const pendingOrders = new Map();

const formatMoney = (value, currency = DEFAULT_CURRENCY) =>
  `${Number(value || 0).toFixed(2)} ${currency}`;

const normalizeCustomer = (customer = {}) => ({
  name: typeof customer?.name === "string" ? customer.name.trim() : "",
  address: typeof customer?.address === "string" ? customer.address.trim() : "",
  phone: typeof customer?.phone === "string" ? customer.phone.trim() : "",
  notes: typeof customer?.notes === "string" ? customer.notes.trim() : "",
  country: typeof customer?.country === "string" ? customer.country.trim() : "",
});

const isCustomerValid = (customer) =>
  Boolean(customer?.name && customer?.address && customer?.phone);

const sendOrderEmail = async ({
  source,
  providerId,
  currency,
  total,
  items,
  customer,
  shipping,
}) => {
  if (!items.length) return;
  if (providerId && processedPayments.has(providerId)) return;
  if (providerId) processedPayments.add(providerId);

  const totalValue =
    Number(total) ||
    items.reduce((sum, item) => sum + item.price * item.qty, 0);

  const orderLines = items
    .map(
      (item) =>
        `- ${item.name}${item.description ? ` (${item.description})` : ""} x${
          item.qty
        } -> ${formatMoney(item.price, currency)}`
    )
    .join("\n");

  const safeCustomer = normalizeCustomer(customer);
  const shippingLabel =
    shipping?.cost === null
      ? "Se cotiza"
      : formatMoney(shipping?.cost || 0, currency);
  const customerText = safeCustomer?.name
    ? `
Cliente:
Nombre: ${safeCustomer.name || "-"}
Direccion: ${safeCustomer.address || "-"}
Movil: ${safeCustomer.phone || "-"}
Pais: ${safeCustomer.country || "-"}
Observaciones: ${safeCustomer.notes || "-"}
Envio: ${shippingLabel}
      `.trim()
    : "";
  const customerHtml = safeCustomer?.name
    ? `
      <h3>Cliente</h3>
      <p><strong>Nombre:</strong> ${safeCustomer.name || "-"}</p>
      <p><strong>Direccion:</strong> ${safeCustomer.address || "-"}</p>
      <p><strong>Movil:</strong> ${safeCustomer.phone || "-"}</p>
      <p><strong>Pais:</strong> ${safeCustomer.country || "-"}</p>
      <p><strong>Observaciones:</strong> ${safeCustomer.notes || "-"}</p>
      <p><strong>Envio:</strong> ${shippingLabel}</p>
    `
    : "";

  await sendMail({
    subject: `Pedido pagado (${source || "pasarela"})`,
    text: `
Metodo: ${source || "-"}
Referencia: ${providerId || "-"}
Moneda: ${currency || DEFAULT_CURRENCY}
Total: ${formatMoney(totalValue, currency)}

${customerText}

Productos:
${orderLines}
    `.trim(),
    html: `
      <h2>Pedido pagado</h2>
      <p><strong>Metodo:</strong> ${source || "-"}</p>
      <p><strong>Referencia:</strong> ${providerId || "-"}</p>
      <p><strong>Moneda:</strong> ${currency || DEFAULT_CURRENCY}</p>
      <p><strong>Total:</strong> ${formatMoney(totalValue, currency)}</p>
      ${customerHtml}
      <h3>Productos</h3>
      <ul>
        ${items
          .map(
            (item) =>
              `<li>${item.name}${
                item.description ? ` (${item.description})` : ""
              } x${item.qty} -> ${formatMoney(item.price, currency)}</li>`
          )
          .join("")}
      </ul>
    `,
    attachments: [],
  });
};

const getPayPalBaseUrl = () =>
  process.env.PAYPAL_ENV === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";

const requestJson = (url, { method = "GET", headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => {
        let parsed = null;
        if (data) {
          try {
            parsed = JSON.parse(data);
          } catch (error) {
            parsed = null;
          }
        }
        resolve({ status: res.statusCode || 500, data: parsed });
      });
    });
    req.on("error", reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });

const getPayPalAccessToken = async () => {
  const clientId = process.env.PAYPAL_CLIENT_ID;
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const auth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const params = new URLSearchParams({ grant_type: "client_credentials" });
  const response = await requestJson(`${getPayPalBaseUrl()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  if (response.status >= 400) return null;
  return response.data?.access_token || null;
};

const verifyPayPalWebhook = async (req) => {
  const webhookId = process.env.PAYPAL_WEBHOOK_ID;
  if (!webhookId) return false;
  const accessToken = await getPayPalAccessToken();
  if (!accessToken) return false;

  const payload = {
    auth_algo: req.get("paypal-auth-algo"),
    cert_url: req.get("paypal-cert-url"),
    transmission_id: req.get("paypal-transmission-id"),
    transmission_sig: req.get("paypal-transmission-sig"),
    transmission_time: req.get("paypal-transmission-time"),
    webhook_id: webhookId,
    webhook_event: req.body,
  };

  const response = await requestJson(
    `${getPayPalBaseUrl()}/v1/notifications/verify-webhook-signature`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }
  );

  return response.data?.verification_status === "SUCCESS";
};

const fetchPayPalOrder = async (orderId) => {
  const accessToken = await getPayPalAccessToken();
  if (!accessToken) return null;
  const response = await requestJson(
    `${getPayPalBaseUrl()}/v2/checkout/orders/${orderId}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    }
  );
  if (response.status >= 400) return null;
  return response.data || null;
};

app.post("/webhooks/stripe", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripe || !webhookSecret) {
      res.status(500).send("Stripe no configurado");
      return;
    }
    const signature = req.headers["stripe-signature"];
    const event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const sessionId = session.id;
      if (processedPayments.has(sessionId)) {
        res.json({ received: true });
        return;
      }
      const customer = normalizeCustomer({
        name: session.metadata?.customer_name,
        address: session.metadata?.customer_address,
        phone: session.metadata?.customer_phone,
        notes: session.metadata?.customer_notes,
        country: session.metadata?.customer_country,
      });
      const shipping = {
        cost:
          session.metadata?.shipping_cost &&
          session.metadata.shipping_cost !== "quote"
            ? Number(session.metadata.shipping_cost)
            : null,
        label: session.metadata?.shipping_label || "",
      };
      const lineItems = await stripe.checkout.sessions.listLineItems(sessionId, {
        limit: 100,
      });
      const items = (lineItems?.data || []).map((item) => ({
        name: item.description || "Producto",
        description: "",
        price: (item.price?.unit_amount || 0) / 100,
        qty: item.quantity || 1,
      }));
      await sendOrderEmail({
        source: "stripe",
        providerId: sessionId,
        currency: (session.currency || DEFAULT_CURRENCY).toUpperCase(),
        total: (session.amount_total || 0) / 100,
        items,
        customer,
        shipping,
      });
    }

    res.json({ received: true });
  } catch (error) {
    res.status(400).send(`Webhook error: ${error?.message || "Error"}`);
  }
});

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

const buildDashboardSeed = () => ({
  storageItems: [],
  orders: [],
  expenses: [],
  stock: {},
});

const isDashboardDataValid = (data) =>
  Boolean(
    data &&
      Array.isArray(data.storageItems) &&
      Array.isArray(data.orders) &&
      Array.isArray(data.expenses)
  );

const normalizeStockMap = (stock) => {
  if (!stock || typeof stock !== "object" || Array.isArray(stock)) return {};
  const next = {};
  Object.entries(stock).forEach(([itemId, qty]) => {
    if (typeof itemId !== "string" || !itemId.trim()) return;
    const parsed = Number(qty);
    next[itemId] = Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  });
  return next;
};

const syncStockWithStorage = (data) => {
  const previous = normalizeStockMap(data?.stock);
  const next = {};
  (Array.isArray(data?.storageItems) ? data.storageItems : []).forEach((item) => {
    if (!item?.id) return;
    next[item.id] = previous[item.id] ?? 0;
  });
  data.stock = next;
  return data;
};

const deductStockForOrderItems = (data, items = []) => {
  syncStockWithStorage(data);
  items.forEach((item) => {
    const itemId = typeof item?.itemId === "string" ? item.itemId.trim() : "";
    if (!itemId || data.stock[itemId] === undefined) return;
    const qty = Math.max(1, Math.floor(Number(item?.qty) || 1));
    // Puede quedar en negativo: marca deuda de fabricación.
    data.stock[itemId] = (data.stock[itemId] || 0) - qty;
  });
};

const getStorageImageNames = (storageItems = []) =>
  storageItems
    .map((item) =>
      typeof item?.imageUrl === "string" && item.imageUrl.startsWith("/uploads/dashboard/")
        ? path.basename(item.imageUrl)
        : ""
    )
    .filter(Boolean);

const collectDashboardImagesForBackup = (storageItems = []) => {
  const imageNames = [...new Set(getStorageImageNames(storageItems))];
  const images = {};
  imageNames.forEach((fileName) => {
    const absolutePath = path.join(dashboardUploadDir, fileName);
    if (!fs.existsSync(absolutePath)) return;
    images[fileName] = fs.readFileSync(absolutePath, "base64");
  });
  return images;
};

const restoreDashboardImagesFromBackup = (images = {}) => {
  if (!images || typeof images !== "object") return;
  if (!fs.existsSync(dashboardUploadDir)) {
    fs.mkdirSync(dashboardUploadDir, { recursive: true });
  }
  Object.entries(images).forEach(([fileName, base64]) => {
    if (typeof fileName !== "string" || typeof base64 !== "string") return;
    const safeFileName = path.basename(fileName);
    const outputPath = path.join(dashboardUploadDir, safeFileName);
    fs.writeFileSync(outputPath, Buffer.from(base64, "base64"));
  });
};

const readDashboardDb = () => {
  if (!fs.existsSync(dashboardDbPath)) {
    fs.writeFileSync(dashboardDbPath, JSON.stringify(buildDashboardSeed(), null, 2), "utf8");
  }
  try {
    const raw = fs.readFileSync(dashboardDbPath, "utf8");
    const parsed = JSON.parse(raw);
    return syncStockWithStorage({
      storageItems: Array.isArray(parsed?.storageItems) ? parsed.storageItems : [],
      orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
      expenses: Array.isArray(parsed?.expenses) ? parsed.expenses : [],
      stock: normalizeStockMap(parsed?.stock),
    });
  } catch (_error) {
    return buildDashboardSeed();
  }
};

const writeDashboardDb = (data) => {
  fs.writeFileSync(dashboardDbPath, JSON.stringify(data, null, 2), "utf8");
};

const buildId = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const toMoney = (value) => Number((Number(value) || 0).toFixed(2));

const normalizeOrderItems = (items, fallback = {}) => {
  if (Array.isArray(items) && items.length) {
    return items
      .map((item) => {
        const itemId = typeof item?.itemId === "string" ? item.itemId.trim() : "";
        const title = typeof item?.title === "string" ? item.title.trim() : "";
        const unitPrice = toMoney(item?.unitPrice);
        const qty = Math.max(1, Math.floor(Number(item?.qty) || 0));
        if (!title || unitPrice <= 0) return null;
        return {
          itemId: itemId || null,
          title,
          unitPrice,
          qty,
          lineTotal: toMoney(unitPrice * qty),
        };
      })
      .filter(Boolean);
  }

  const fallbackTitle =
    typeof fallback?.itemTitle === "string" ? fallback.itemTitle.trim() : "";
  const fallbackUnitPrice = toMoney(fallback?.unitPrice);
  if (fallbackTitle && fallbackUnitPrice > 0) {
    return [
      {
        itemId: typeof fallback?.itemId === "string" ? fallback.itemId.trim() || null : null,
        title: fallbackTitle,
        unitPrice: fallbackUnitPrice,
        qty: 1,
        lineTotal: fallbackUnitPrice,
      },
    ];
  }

  return [];
};

const getOrderTotal = (order) => {
  const items = normalizeOrderItems(order?.items, order);
  return toMoney(items.reduce((sum, item) => sum + toMoney(item.lineTotal), 0));
};

const buildOrderTitle = (order) => {
  const items = normalizeOrderItems(order?.items, order);
  if (!items.length) return "Pedido";
  return items.map((item) => `${item.qty} ${item.title}`).join(", ");
};

const FISCAL_IVA_RATE = 0.21;

const inferOrderPlatform = (order) => {
  const explicit = typeof order?.platform === "string" ? order.platform.trim().toLowerCase() : "";
  if (explicit === "vinted" || explicit === "wallapop" || explicit === "restos") {
    return explicit;
  }
  const notes = typeof order?.notes === "string" ? order.notes : "";
  if (/vinted/i.test(notes)) return "vinted";
  if (/wallapop/i.test(notes)) return "wallapop";
  return "restos";
};

const isFiscalOrder = (order) => {
  const channel = typeof order?.channel === "string" ? order.channel.trim().toLowerCase() : "";
  if (channel === "fiscal") return true;
  if (channel === "restos") return false;
  const platform = inferOrderPlatform(order);
  return platform === "vinted" || platform === "wallapop";
};

const fiscalPlatform = (order) => {
  const platform = inferOrderPlatform(order);
  return platform === "vinted" || platform === "wallapop" ? platform : "";
};

const madridDateParts = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const read = (type) => parts.find((part) => part.type === type)?.value || "";
  const year = Number(read("year"));
  const month = Number(read("month"));
  const day = Number(read("day"));
  if (!year || !month || !day) return null;
  return {
    year,
    month,
    day,
    label: `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`,
  };
};

const splitIncludedIva = (gross) => {
  const total = toMoney(gross);
  const base = toMoney(total / (1 + FISCAL_IVA_RATE));
  const iva = toMoney(total - base);
  return { total, base, iva };
};

const splitExpenseAmounts = (expense) => {
  const total = toMoney(expense?.amount);
  if (expense?.sinIva) {
    return { total, base: total, iva: 0 };
  }
  return splitIncludedIva(total);
};

const QUARTER_LABELS = {
  1: "1T enero-marzo",
  2: "2T abril-junio",
  3: "3T julio-septiembre",
  4: "4T octubre-diciembre",
};

const MONTH_LABELS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

const parseBillingPeriod = (query) => {
  const kind = typeof query?.period === "string" ? query.period.trim().toLowerCase() : "";
  const year = Number(query?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return { error: "Elige un año válido." };
  }
  if (kind === "month") {
    const month = Number(query?.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return { error: "Elige un mes válido." };
    }
    return {
      period: {
        kind,
        year,
        month,
        label: `${MONTH_LABELS[month - 1]} ${year}`,
        fileSuffix: `${year}-${String(month).padStart(2, "0")}`,
      },
    };
  }
  if (kind === "quarter") {
    const quarter = Number(query?.quarter);
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) {
      return { error: "Elige un trimestre del 1 al 4." };
    }
    return {
      period: {
        kind,
        year,
        quarter,
        label: `${QUARTER_LABELS[quarter]} ${year}`,
        fileSuffix: `${year}-T${quarter}`,
      },
    };
  }
  if (kind === "year") {
    return {
      period: {
        kind,
        year,
        label: `Año ${year}`,
        fileSuffix: String(year),
      },
    };
  }
  return { error: "El periodo de facturación no es válido." };
};

const dateMatchesBillingPeriod = (value, period) => {
  const parts = madridDateParts(value);
  if (!parts || parts.year !== period.year) return false;
  if (period.kind === "year") return true;
  if (period.kind === "month") return parts.month === period.month;
  const quarter = Math.floor((parts.month - 1) / 3) + 1;
  return quarter === period.quarter;
};

const buildBillingWorkbook = (data, period) => {
  const sales = data.orders
    .filter((order) => isFiscalOrder(order) && fiscalPlatform(order))
    .filter((order) => dateMatchesBillingPeriod(order.createdAt || order.updatedAt, period))
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  const expenses = data.expenses
    .filter((expense) => dateMatchesBillingPeriod(expense.createdAt, period))
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

  const saleRows = [
    ["Fecha", "Plataforma", "Pedido", "Notas", "Precio IVA incluido", "Base imponible", "IVA 21%", "Cobrado"],
  ];
  const saleTotals = {
    vinted: { base: 0, iva: 0, total: 0, count: 0 },
    wallapop: { base: 0, iva: 0, total: 0, count: 0 },
  };
  sales.forEach((order) => {
    const platform = fiscalPlatform(order);
    const amounts = splitIncludedIva(getOrderTotal(order));
    const bucket = saleTotals[platform];
    bucket.base = toMoney(bucket.base + amounts.base);
    bucket.iva = toMoney(bucket.iva + amounts.iva);
    bucket.total = toMoney(bucket.total + amounts.total);
    bucket.count += 1;
    const when = madridDateParts(order.createdAt || order.updatedAt);
    saleRows.push([
      when?.label || "",
      platform === "vinted" ? "Vinted" : "Wallapop",
      buildOrderTitle(order),
      typeof order.notes === "string" ? order.notes : "",
      amounts.total,
      amounts.base,
      amounts.iva,
      order?.status?.paid ? "Sí" : "No",
    ]);
  });

  const expenseRows = [
    ["Fecha", "Concepto", "Precio", "Base imponible", "IVA 21%", "Sin IVA"],
  ];
  const expenseTotals = { base: 0, iva: 0, total: 0, count: 0 };
  expenses.forEach((expense) => {
    const amounts = splitExpenseAmounts(expense);
    expenseTotals.base = toMoney(expenseTotals.base + amounts.base);
    expenseTotals.iva = toMoney(expenseTotals.iva + amounts.iva);
    expenseTotals.total = toMoney(expenseTotals.total + amounts.total);
    expenseTotals.count += 1;
    const when = madridDateParts(expense.createdAt);
    expenseRows.push([
      when?.label || "",
      typeof expense.title === "string" ? expense.title : "",
      amounts.total,
      amounts.base,
      amounts.iva,
      expense?.sinIva ? "Sí" : "No",
    ]);
  });

  const salesBase = toMoney(saleTotals.vinted.base + saleTotals.wallapop.base);
  const salesIva = toMoney(saleTotals.vinted.iva + saleTotals.wallapop.iva);
  const salesTotal = toMoney(saleTotals.vinted.total + saleTotals.wallapop.total);
  const summaryRows = [
    ["Bant3D", "Facturación Vinted y Wallapop"],
    ["Periodo", period.label],
    ["Criterio IVA", "Precio con IVA 21% incluido"],
    [],
    ["Concepto", "Operaciones", "Base imponible", "IVA 21%", "Total IVA incluido"],
    ["Ventas Vinted", saleTotals.vinted.count, saleTotals.vinted.base, saleTotals.vinted.iva, saleTotals.vinted.total],
    ["Ventas Wallapop", saleTotals.wallapop.count, saleTotals.wallapop.base, saleTotals.wallapop.iva, saleTotals.wallapop.total],
    ["Total ventas", saleTotals.vinted.count + saleTotals.wallapop.count, salesBase, salesIva, salesTotal],
    ["Total gastos", expenseTotals.count, expenseTotals.base, expenseTotals.iva, expenseTotals.total],
    ["Ventas menos gastos", "", "", toMoney(salesIva - expenseTotals.iva), toMoney(salesTotal - expenseTotals.total)],
  ];

  if (period.kind === "month") {
    const rendimiento = toMoney(salesBase - expenseTotals.base);
    const irpf = rendimiento > 0 ? toMoney(rendimiento * 0.2) : 0;
    const restante = toMoney(rendimiento - irpf);
    const laura = toMoney(restante * 0.2);
    const yo = toMoney(restante - laura);
    const cuentaIva = toMoney(salesIva - expenseTotals.iva);
    summaryRows.push(
      [],
      [],
      ["A ingresar en las cuentas", "Mismo mes fiscal que el resumen de arriba"],
      ["Ventas del mes con IVA", salesTotal],
      ["Base sin IVA", salesBase],
      ["Gastos del mes sin IVA", expenseTotals.base],
      ["Rendimiento (base menos gastos)", rendimiento],
      ["IRPF 20% del rendimiento", irpf],
      ["Restante después del IRPF", restante],
      [],
      ["Cuenta IVA", cuentaIva],
      ["Cuenta IRPF", irpf],
      ["Laura 20%", laura],
      ["Yo 80%", yo]
    );
  }

  const workbook = XLSX.utils.book_new();
  const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
  const salesSheet = XLSX.utils.aoa_to_sheet(saleRows);
  const expenseSheet = XLSX.utils.aoa_to_sheet(expenseRows);
  summarySheet["!cols"] = [{ wch: 36 }, { wch: 42 }, { wch: 18 }, { wch: 14 }, { wch: 20 }];
  salesSheet["!cols"] = [
    { wch: 12 },
    { wch: 12 },
    { wch: 42 },
    { wch: 36 },
    { wch: 20 },
    { wch: 18 },
    { wch: 12 },
    { wch: 12 },
  ];
  expenseSheet["!cols"] = [{ wch: 12 }, { wch: 48 }, { wch: 14 }, { wch: 18 }, { wch: 12 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(workbook, summarySheet, "Resumen");
  XLSX.utils.book_append_sheet(workbook, salesSheet, "Ventas");
  XLSX.utils.book_append_sheet(workbook, expenseSheet, "Gastos");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
};

const readRequestCookie = (req, name) => {
  const raw = String(req.headers.cookie || "");
  if (!raw) return "";
  const parts = raw.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) !== name) continue;
    return decodeURIComponent(trimmed.slice(eq + 1));
  }
  return "";
};

const createDashboardSessionToken = () => {
  const exp = Date.now() + DASHBOARD_SESSION_DAYS * 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: dashboardAuthUser, exp }), "utf8").toString(
    "base64url"
  );
  const sig = crypto.createHmac("sha256", dashboardSessionSecret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
};

const isValidDashboardSession = (token) => {
  if (!token || typeof token !== "string" || !token.includes(".")) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = crypto
    .createHmac("sha256", dashboardSessionSecret)
    .update(payload)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data?.u !== dashboardAuthUser) return false;
    if (!Number.isFinite(data?.exp) || data.exp < Date.now()) return false;
    return true;
  } catch (_error) {
    return false;
  }
};

const hasValidBasicAuth = (req) => {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Basic ")) return false;
  const encoded = authHeader.split(" ")[1] || "";
  let decoded = "";
  try {
    decoded = Buffer.from(encoded, "base64").toString("utf8");
  } catch (_error) {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator === -1) return false;
  const user = decoded.slice(0, separator);
  const pass = decoded.slice(separator + 1);
  return user === dashboardAuthUser && pass === dashboardAuthPass;
};

const setDashboardSessionCookie = (res, token) => {
  const maxAge = DASHBOARD_SESSION_DAYS * 24 * 60 * 60;
  const secure = process.env.NODE_ENV === "production" || process.env.FLY_APP_NAME ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${DASHBOARD_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`
  );
};

const dashboardAuth = (req, res, next) => {
  const sessionToken = readRequestCookie(req, DASHBOARD_COOKIE);
  if (isValidDashboardSession(sessionToken) || hasValidBasicAuth(req)) {
    next();
    return;
  }

  const accept = String(req.headers.accept || "");
  const wantsHtml = req.method === "GET" && accept.includes("text/html");
  if (wantsHtml) {
    res.redirect("/BANTDASHBOARD/login");
    return;
  }

  res.set("WWW-Authenticate", 'Basic realm="Bant3D Dashboard"');
  res.status(401).json({ error: "Autorizacion requerida" });
};

const buildDashboardSummary = (data) => {
  const incomeRows = data.orders
    .filter((order) => Boolean(order?.status?.paid))
    .map((order) => ({
      id: order.id,
      title: buildOrderTitle(order),
      amount: getOrderTotal(order),
      createdAt: order.updatedAt || order.createdAt,
    }));
  const totalIncome = incomeRows.reduce((sum, row) => sum + row.amount, 0);
  const totalExpense = data.expenses.reduce((sum, row) => sum + toMoney(row.amount), 0);
  return {
    totals: {
      income: toMoney(totalIncome),
      expense: toMoney(totalExpense),
      balance: toMoney(totalIncome - totalExpense),
      paidOrders: incomeRows.length,
      pendingOrders: data.orders.filter((order) => !order?.status?.paid).length,
    },
    incomeRows,
    expenses: data.expenses,
  };
};

app.get("/BANTDASHBOARD/login", (req, res) => {
  const sessionToken = readRequestCookie(req, DASHBOARD_COOKIE);
  if (isValidDashboardSession(sessionToken)) {
    res.redirect("/BANTDASHBOARD");
    return;
  }
  res.sendFile(path.join(__dirname, "dashboard-login.html"));
});

app.post("/BANTDASHBOARD/login", (req, res) => {
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (username !== dashboardAuthUser || password !== dashboardAuthPass) {
    res.redirect("/BANTDASHBOARD/login?error=1");
    return;
  }
  setDashboardSessionCookie(res, createDashboardSessionToken());
  res.redirect("/BANTDASHBOARD");
});

app.get("/BANTDASHBOARD", dashboardAuth, (_req, res) => {
  res.sendFile(path.join(__dirname, "dashboard.html"));
});

app.get("/api/store/products", (_req, res) => {
  const data = readDashboardDb();
  const products = data.storageItems
    .filter((item) => !item?.hidden)
    .map((item) => ({
      id: typeof item?.id === "string" ? item.id : "",
      title: typeof item?.title === "string" ? item.title.trim() : "",
      description:
        typeof item?.description === "string" ? item.description.trim() : "",
      price: toMoney(item?.price),
      imageUrl:
        typeof item?.imageUrl === "string" &&
        item.imageUrl.startsWith("/uploads/dashboard/")
          ? item.imageUrl
          : "",
    }))
    .filter((item) => item.id && item.title && item.price > 0);

  res.set("Cache-Control", "no-store");
  res.json({ products });
});

app.get("/api/dashboard/bootstrap", dashboardAuth, (_req, res) => {
  const data = readDashboardDb();
  const summary = buildDashboardSummary(data);
  res.json({
    storageItems: data.storageItems,
    orders: data.orders,
    expenses: data.expenses,
    stock: data.stock,
    summary,
  });
});

app.get("/api/dashboard/summary", dashboardAuth, (_req, res) => {
  const data = readDashboardDb();
  res.json(buildDashboardSummary(data));
});

app.get("/api/dashboard/billing", dashboardAuth, (req, res) => {
  const parsed = parseBillingPeriod(req.query || {});
  if (parsed.error) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const data = readDashboardDb();
  const buffer = buildBillingWorkbook(data, parsed.period);
  const fileName = `bant3d-facturacion-${parsed.period.fileSuffix}.xlsx`;
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.send(buffer);
});

app.get("/api/dashboard/backup", dashboardAuth, (_req, res) => {
  const data = readDashboardDb();
  const backupPayload = {
    version: 1,
    createdAt: new Date().toISOString(),
    app: "bant3d-dashboard",
    data,
    images: collectDashboardImagesForBackup(data.storageItems),
  };
  const fileName = `bant3d-dashboard-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.send(JSON.stringify(backupPayload, null, 2));
});

app.post(
  "/api/dashboard/backup/import",
  dashboardAuth,
  dashboardBackupUpload.single("backupFile"),
  (req, res) => {
    if (!req.file?.buffer) {
      res.status(400).json({ error: "Debes seleccionar un archivo de backup JSON." });
      return;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(req.file.buffer.toString("utf8"));
    } catch (_error) {
      res.status(400).json({ error: "El archivo no es un JSON válido." });
      return;
    }

    const restoredData = parsed?.data || parsed;
    if (!isDashboardDataValid(restoredData)) {
      res.status(400).json({
        error: "El backup no tiene el formato esperado (storageItems, orders y expenses).",
      });
      return;
    }

    const normalizedData = syncStockWithStorage({
      storageItems: restoredData.storageItems,
      orders: restoredData.orders,
      expenses: restoredData.expenses,
      stock: normalizeStockMap(restoredData.stock),
    });
    writeDashboardDb(normalizedData);
    restoreDashboardImagesFromBackup(parsed?.images);

    res.json({
      ok: true,
      message: "Backup cargado correctamente.",
      totals: {
        storageItems: normalizedData.storageItems.length,
        orders: normalizedData.orders.length,
        expenses: normalizedData.expenses.length,
        stockItems: Object.keys(normalizedData.stock).length,
      },
    });
  }
);

app.post("/api/dashboard/storage", dashboardAuth, dashboardImageUpload.single("image"), (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const description =
    typeof req.body?.description === "string" ? req.body.description.trim() : "";
  const price = toMoney(req.body?.price);
  if (!title || price <= 0) {
    res.status(400).json({ error: "Titulo y precio validos son obligatorios." });
    return;
  }

  const data = readDashboardDb();
  const item = {
    id: buildId("item"),
    title,
    description,
    price,
    hidden: false,
    imageUrl: req.file ? `/uploads/dashboard/${req.file.filename}` : "",
    createdAt: new Date().toISOString(),
  };
  data.storageItems.unshift(item);
  syncStockWithStorage(data);
  writeDashboardDb(data);
  res.status(201).json(item);
});

app.patch("/api/dashboard/storage/:id", dashboardAuth, dashboardImageUpload.single("image"), (req, res) => {
  const data = readDashboardDb();
  const item = data.storageItems.find((row) => row.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: "Articulo no encontrado." });
    return;
  }
  const maybeTitle = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const maybeDescription =
    typeof req.body?.description === "string" ? req.body.description.trim() : "";
  const maybePrice = req.body?.price !== undefined ? toMoney(req.body.price) : null;
  if (maybeTitle) item.title = maybeTitle;
  if (req.body?.description !== undefined) item.description = maybeDescription;
  if (maybePrice !== null && maybePrice > 0) item.price = maybePrice;
  if (req.body?.hidden !== undefined) {
    item.hidden = req.body.hidden === true || req.body.hidden === "true";
  }
  if (req.file) {
    item.imageUrl = `/uploads/dashboard/${req.file.filename}`;
  }
  item.updatedAt = new Date().toISOString();
  writeDashboardDb(data);
  res.json(item);
});

app.delete("/api/dashboard/storage/:id", dashboardAuth, (req, res) => {
  const data = readDashboardDb();
  const before = data.storageItems.length;
  data.storageItems = data.storageItems.filter((row) => row.id !== req.params.id);
  if (before === data.storageItems.length) {
    res.status(404).json({ error: "Articulo no encontrado." });
    return;
  }
  syncStockWithStorage(data);
  writeDashboardDb(data);
  res.json({ ok: true });
});

app.patch("/api/dashboard/stock/:id", dashboardAuth, (req, res) => {
  const data = readDashboardDb();
  const item = data.storageItems.find((row) => row.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: "Articulo no encontrado." });
    return;
  }
  syncStockWithStorage(data);
  if (req.body?.qty !== undefined) {
    const parsed = Number(req.body.qty);
    data.stock[item.id] = Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  } else if (req.body?.delta !== undefined) {
    const delta = Math.trunc(Number(req.body.delta) || 0);
    data.stock[item.id] = (data.stock[item.id] || 0) + delta;
  } else {
    res.status(400).json({ error: "Indica qty o delta para actualizar el stock." });
    return;
  }
  writeDashboardDb(data);
  res.json({ itemId: item.id, title: item.title, qty: data.stock[item.id] });
});

app.post("/api/dashboard/orders", dashboardAuth, (req, res) => {
  const items = normalizeOrderItems(req.body?.items, req.body || {});
  if (!items.length) {
    res.status(400).json({ error: "Debes añadir al menos un articulo valido al pedido." });
    return;
  }
  const channel = req.body?.channel === "restos" ? "restos" : "fiscal";
  const requestedPlatform =
    typeof req.body?.platform === "string" ? req.body.platform.trim().toLowerCase() : "";
  const platform =
    channel === "fiscal"
      ? requestedPlatform
      : "restos";
  if (channel === "fiscal" && platform !== "vinted" && platform !== "wallapop") {
    res.status(400).json({ error: "Indica si el pedido es de Vinted o de Wallapop." });
    return;
  }
  const data = readDashboardDb();
  const total = toMoney(items.reduce((sum, item) => sum + item.lineTotal, 0));
  const order = {
    id: buildId("order"),
    items,
    itemId: items[0]?.itemId || null,
    itemTitle: buildOrderTitle({ items }),
    unitPrice: total,
    total,
    channel,
    platform,
    status: {
      done: Boolean(req.body?.status?.done),
      sent: Boolean(req.body?.status?.sent),
      paid: Boolean(req.body?.status?.paid),
    },
    notes: typeof req.body?.notes === "string" ? req.body.notes.trim() : "",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  data.orders.unshift(order);
  deductStockForOrderItems(data, items);
  writeDashboardDb(data);
  res.status(201).json(order);
});

app.patch("/api/dashboard/orders/:id", dashboardAuth, (req, res) => {
  const data = readDashboardDb();
  const order = data.orders.find((row) => row.id === req.params.id);
  if (!order) {
    res.status(404).json({ error: "Pedido no encontrado." });
    return;
  }
  if (typeof req.body?.itemTitle === "string" && req.body.itemTitle.trim()) {
    order.itemTitle = req.body.itemTitle.trim();
  }
  if (req.body?.unitPrice !== undefined) {
    const maybeUnitPrice = toMoney(req.body.unitPrice);
    if (maybeUnitPrice > 0) {
      order.unitPrice = maybeUnitPrice;
    }
  }
  if (Array.isArray(req.body?.items)) {
    const normalizedItems = normalizeOrderItems(req.body.items, order);
    if (normalizedItems.length) {
      order.items = normalizedItems;
      const total = toMoney(normalizedItems.reduce((sum, item) => sum + item.lineTotal, 0));
      order.total = total;
      order.unitPrice = total;
      order.itemId = normalizedItems[0]?.itemId || null;
      order.itemTitle = buildOrderTitle({ items: normalizedItems });
    }
  }
  if (req.body?.status && typeof req.body.status === "object") {
    order.status = {
      done: Boolean(req.body.status.done),
      sent: Boolean(req.body.status.sent),
      paid: Boolean(req.body.status.paid),
    };
  }
  if (req.body?.notes !== undefined) {
    order.notes = typeof req.body.notes === "string" ? req.body.notes.trim() : "";
  }
  order.updatedAt = new Date().toISOString();
  writeDashboardDb(data);
  res.json(order);
});

app.delete("/api/dashboard/orders/:id", dashboardAuth, (req, res) => {
  const data = readDashboardDb();
  const before = data.orders.length;
  data.orders = data.orders.filter((row) => row.id !== req.params.id);
  if (before === data.orders.length) {
    res.status(404).json({ error: "Pedido no encontrado." });
    return;
  }
  writeDashboardDb(data);
  res.json({ ok: true });
});

app.post("/api/dashboard/expenses", dashboardAuth, (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const amount = toMoney(req.body?.amount);
  if (!title || amount <= 0) {
    res.status(400).json({ error: "Titulo y precio validos son obligatorios." });
    return;
  }
  const data = readDashboardDb();
  const expense = {
    id: buildId("expense"),
    title,
    amount,
    sinIva: req.body?.sinIva === true || req.body?.sinIva === "true",
    createdAt: new Date().toISOString(),
  };
  data.expenses.unshift(expense);
  writeDashboardDb(data);
  res.status(201).json(expense);
});

app.patch("/api/dashboard/expenses/:id", dashboardAuth, (req, res) => {
  const data = readDashboardDb();
  const expense = data.expenses.find((row) => row.id === req.params.id);
  if (!expense) {
    res.status(404).json({ error: "Gasto no encontrado." });
    return;
  }
  if (req.body?.sinIva !== undefined) {
    expense.sinIva = req.body.sinIva === true || req.body.sinIva === "true";
  }
  expense.updatedAt = new Date().toISOString();
  writeDashboardDb(data);
  res.json(expense);
});

app.delete("/api/dashboard/expenses/:id", dashboardAuth, (req, res) => {
  const data = readDashboardDb();
  const before = data.expenses.length;
  data.expenses = data.expenses.filter((row) => row.id !== req.params.id);
  if (before === data.expenses.length) {
    res.status(404).json({ error: "Gasto no encontrado." });
    return;
  }
  writeDashboardDb(data);
  res.json({ ok: true });
});

const sendMail = async ({ to, subject, text, html, attachments }) => {
  const transporter = buildTransporter();
  if (!transporter) {
    throw new Error("SMTP no configurado");
  }

  await transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: to || getRecipient(),
    subject,
    text,
    html,
    attachments,
  });
};

app.post("/api/request", upload.single("attachment"), async (req, res) => {
  try {
    const { name, email, service, budget, details } = req.body;
    const file = req.file;

    const attachments = file
      ? [
          {
            filename: file.originalname,
            path: file.path,
          },
        ]
      : [];

    await sendMail({
      subject: `Nueva solicitud - ${name || "Sin nombre"}`,
      text: `
Nombre: ${name || "-"}
Email: ${email || "-"}
Servicio: ${service || "-"}
Presupuesto: ${budget || "-"}
Detalles: ${details || "-"}
`.trim(),
      html: `
        <h2>Nueva solicitud</h2>
        <p><strong>Nombre:</strong> ${name || "-"}</p>
        <p><strong>Email:</strong> ${email || "-"}</p>
        <p><strong>Servicio:</strong> ${service || "-"}</p>
        <p><strong>Presupuesto:</strong> ${budget || "-"}</p>
        <p><strong>Detalles:</strong><br/>${details || "-"}</p>
      `,
      attachments,
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({
      error: error?.message || "No se pudo enviar la solicitud.",
    });
  }
});

app.post("/api/color-request", upload.none(), async (req, res) => {
  try {
    const { product, name, phone, email, color, notes } = req.body;

    await sendMail({
      subject: `Consulta color - ${product || "Producto"}`,
      text: `
Producto: ${product || "-"}
Nombre: ${name || "-"}
Telefono: ${phone || "-"}
Email: ${email || "-"}
Color: ${color || "-"}
Observaciones: ${notes || "-"}
`.trim(),
      html: `
        <h2>Consulta color especial</h2>
        <p><strong>Producto:</strong> ${product || "-"}</p>
        <p><strong>Nombre:</strong> ${name || "-"}</p>
        <p><strong>Telefono:</strong> ${phone || "-"}</p>
        <p><strong>Email:</strong> ${email || "-"}</p>
        <p><strong>Color:</strong> ${color || "-"}</p>
        <p><strong>Observaciones:</strong><br/>${notes || "-"}</p>
      `,
      attachments: [],
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({
      error: error?.message || "No se pudo enviar la consulta.",
    });
  }
});

app.post("/api/arirang-participation", async (req, res) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const createdAt =
      typeof req.body?.createdAt === "string" ? req.body.createdAt : new Date().toISOString();
    const songsOrder = Array.isArray(req.body?.songsOrder) ? req.body.songsOrder : [];

    if (!name || !email) {
      res.status(400).json({ error: "Nombre y email son obligatorios." });
      return;
    }

    if (!songsOrder.length) {
      res.status(400).json({ error: "Debes enviar el orden de canciones." });
      return;
    }

    const normalizedSongs = songsOrder
      .map((song, index) => ({
        position: Number(song?.position) || index + 1,
        title: typeof song?.title === "string" ? song.title.trim() : "",
      }))
      .filter((song) => song.title);

    if (!normalizedSongs.length) {
      res.status(400).json({ error: "El orden de canciones no es valido." });
      return;
    }

    const songsText = normalizedSongs
      .map((song) => `${song.position}. ${song.title}`)
      .join("\n");

    await sendMail({
      subject: `Nueva porra ARIRANG - ${name}`,
      text: `
Nueva participacion en Porra ARIRANG ARMY Cadiz

Nombre: ${name}
Email: ${email}
Fecha: ${createdAt}

Orden de canciones:
${songsText}
      `.trim(),
      html: `
        <h2>Nueva participacion en Porra ARIRANG ARMY Cadiz</h2>
        <p><strong>Nombre:</strong> ${name}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Fecha:</strong> ${createdAt}</p>
        <h3>Orden de canciones</h3>
        <ol>
          ${normalizedSongs.map((song) => `<li>${song.title}</li>`).join("")}
        </ol>
      `,
      attachments: [],
    });

    await sendMail({
      to: email,
      subject: "Hemos recibido tu porra ARIRANG",
      text: `
Hola ${name},

Gracias por participar en la Porra ARIRANG ARMY Cadiz.
Hemos recibido correctamente tu orden de canciones:

${songsText}

Nos vemos en el evento.
      `.trim(),
      html: `
        <h2>Hemos recibido tu porra ARIRANG</h2>
        <p>Hola <strong>${name}</strong>,</p>
        <p>Gracias por participar en la Porra ARIRANG ARMY Cadiz.</p>
        <p>Este es el orden de canciones que registramos:</p>
        <ol>
          ${normalizedSongs.map((song) => `<li>${song.title}</li>`).join("")}
        </ol>
        <p>Nos vemos en el evento.</p>
      `,
      attachments: [],
    });

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({
      error: error?.message || "No se pudo registrar la participacion.",
    });
  }
});

app.post("/api/checkout/stripe", async (req, res) => {
  try {
    if (!stripe) {
      res.status(500).json({ error: "Stripe no está configurado." });
      return;
    }
    const items = normalizeItems(req.body?.items);
    const customer = normalizeCustomer(req.body?.customer);
    const shipping = req.body?.shipping || {};
    if (!items.length) {
      res.status(400).json({ error: "No hay productos para cobrar." });
      return;
    }
    if (!isCustomerValid(customer)) {
      res.status(400).json({ error: "Datos de envio incompletos." });
      return;
    }

    const currency = (req.body?.currency || DEFAULT_CURRENCY).toLowerCase();
    const baseUrl = getBaseUrl(req);
    const successUrl = req.body?.successUrl || `${baseUrl}/tienda.html?payment=success`;
    const cancelUrl = req.body?.cancelUrl || `${baseUrl}/tienda.html?payment=cancel`;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      metadata: {
        customer_name: customer.name,
        customer_address: customer.address,
        customer_phone: customer.phone,
        customer_notes: customer.notes || "",
        customer_country: customer.country || "",
        shipping_cost:
          typeof shipping?.cost === "number" ? shipping.cost.toString() : "quote",
        shipping_label: typeof shipping?.label === "string" ? shipping.label : "",
      },
      line_items: items.map((item) => ({
        price_data: {
          currency,
          product_data: {
            name: item.name,
            description: item.description || undefined,
          },
          unit_amount: Math.round(item.price * 100),
        },
        quantity: item.qty,
      })),
      success_url: successUrl,
      cancel_url: cancelUrl,
    });

    res.json({ url: session.url, sessionId: session.id });
  } catch (error) {
    res.status(500).json({
      error: error?.message || "No se pudo iniciar el pago con tarjeta.",
    });
  }
});

app.post("/api/checkout/paypal", async (req, res) => {
  try {
    const client = buildPayPalClient();
    if (!client) {
      res.status(500).json({ error: "PayPal no está configurado." });
      return;
    }
    const items = normalizeItems(req.body?.items);
    const customer = normalizeCustomer(req.body?.customer);
    const shipping = req.body?.shipping || {};
    if (!items.length) {
      res.status(400).json({ error: "No hay productos para cobrar." });
      return;
    }
    if (!isCustomerValid(customer)) {
      res.status(400).json({ error: "Datos de envio incompletos." });
      return;
    }

    const currency = (req.body?.currency || DEFAULT_CURRENCY).toUpperCase();
    const baseUrl = getBaseUrl(req);
    const returnUrl = req.body?.successUrl || `${baseUrl}/tienda.html?payment=success`;
    const cancelUrl = req.body?.cancelUrl || `${baseUrl}/tienda.html?payment=cancel`;
    const total = items.reduce((sum, item) => sum + item.price * item.qty, 0);

    const request = new paypal.orders.OrdersCreateRequest();
    request.prefer("return=representation");
    request.requestBody({
      intent: "CAPTURE",
      purchase_units: [
        {
          amount: {
            currency_code: currency,
            value: total.toFixed(2),
            breakdown: {
              item_total: {
                currency_code: currency,
                value: total.toFixed(2),
              },
            },
          },
          items: items.map((item) => ({
            name: item.name,
            description: item.description || undefined,
            unit_amount: {
              currency_code: currency,
              value: item.price.toFixed(2),
            },
            quantity: item.qty.toString(),
          })),
        },
      ],
      application_context: {
        brand_name: "Bant3D",
        landing_page: "LOGIN",
        user_action: "PAY_NOW",
        return_url: returnUrl,
        cancel_url: cancelUrl,
      },
    });

    const response = await client.execute(request);
    const approve = response?.result?.links?.find((link) => link.rel === "approve");
    if (!approve?.href) {
      res.status(500).json({ error: "No se pudo generar el enlace de PayPal." });
      return;
    }

    const orderId = response?.result?.id;
    if (orderId) {
      pendingOrders.set(orderId, { customer, shipping });
    }

    res.json({ url: approve.href, orderId });
  } catch (error) {
    res.status(500).json({
      error: error?.message || "No se pudo iniciar el pago con PayPal.",
    });
  }
});

app.post("/webhooks/paypal", async (req, res) => {
  try {
    const verified = await verifyPayPalWebhook(req);
    if (!verified) {
      res.status(400).send("Webhook no verificado");
      return;
    }

    const eventType = req.body?.event_type || "";
    if (eventType !== "PAYMENT.CAPTURE.COMPLETED") {
      res.json({ received: true });
      return;
    }

    const resource = req.body?.resource || {};
    const relatedOrderId = resource?.supplementary_data?.related_ids?.order_id;
    const orderId = relatedOrderId || resource?.id;
    if (!orderId) {
      res.json({ received: true });
      return;
    }

    const order = await fetchPayPalOrder(orderId);
    if (!order) {
      res.json({ received: true });
      return;
    }

    const currency = order.purchase_units?.[0]?.amount?.currency_code || DEFAULT_CURRENCY;
    const total = Number(order.purchase_units?.[0]?.amount?.value || 0);
    const items =
      order.purchase_units?.flatMap((unit) =>
        (unit.items || []).map((item) => ({
          name: item.name || "Producto",
          description: item.description || "",
          price: Number(item.unit_amount?.value || 0),
          qty: Number(item.quantity || 1),
        }))
      ) || [];
    const pending = pendingOrders.get(orderId);
    if (pending) {
      pendingOrders.delete(orderId);
    }

    await sendOrderEmail({
      source: "paypal",
      providerId: orderId,
      currency,
      total,
      items,
      customer: pending?.customer,
      shipping: pending?.shipping,
    });

    res.json({ received: true });
  } catch (error) {
    res.status(500).send("Error webhook PayPal");
  }
});

app.get("/arirang", (req, res) => {
  res.sendFile(path.join(__dirname, "arirang.html"));
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor iniciado en puerto ${PORT}`);
});
