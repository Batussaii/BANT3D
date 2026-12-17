const moneyFmt = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
});

const state = {
  storageItems: [],
  orders: [],
  expenses: [],
  stock: {},
  summary: null,
};

const pendingOrderItems = {
  fiscal: [],
  restos: [],
};

const inferOrderPlatform = (order) => {
  const explicit = String(order?.platform || "").trim().toLowerCase();
  if (explicit === "vinted" || explicit === "wallapop" || explicit === "restos") {
    return explicit;
  }
  const notes = String(order?.notes || "");
  if (/vinted/i.test(notes)) return "vinted";
  if (/wallapop/i.test(notes)) return "wallapop";
  return "restos";
};

const isFiscalOrder = (order) => {
  const channel = String(order?.channel || "").trim().toLowerCase();
  if (channel === "fiscal") return true;
  if (channel === "restos") return false;
  const platform = inferOrderPlatform(order);
  return platform === "vinted" || platform === "wallapop";
};

const platformLabel = (order) => {
  const platform = inferOrderPlatform(order);
  if (platform === "vinted") return "Vinted";
  if (platform === "wallapop") return "Wallapop";
  return "Restos";
};

const formatOrderDate = (order) => {
  const iso = order?.createdAt || order?.updatedAt;
  if (!iso) return "-";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
};

let resumeChart = null;

const $ = (sel) => document.querySelector(sel);

const escapeHtml = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

const normalizeOrderItems = (order) => {
  if (Array.isArray(order?.items) && order.items.length) {
    return order.items
      .map((item) => ({
        itemId: item?.itemId || null,
        title: String(item?.title || "").trim(),
        unitPrice: Number(item?.unitPrice) || 0,
        qty: Math.max(1, Math.floor(Number(item?.qty) || 1)),
      }))
      .filter((item) => item.title && item.unitPrice > 0);
  }

  if (order?.itemTitle && Number(order?.unitPrice) > 0) {
    return [
      {
        itemId: order.itemId || null,
        title: String(order.itemTitle),
        unitPrice: Number(order.unitPrice),
        qty: 1,
      },
    ];
  }
  return [];
};

const getOrderTotal = (order) =>
  normalizeOrderItems(order).reduce((sum, item) => sum + item.unitPrice * item.qty, 0);

const renderOrderItemsBlock = (order) => {
  const items = normalizeOrderItems(order);
  if (!items.length) {
    return "<span>-</span>";
  }
  return items
    .map((item) => `<div>${item.qty} ${escapeHtml(item.title)}</div>`)
    .join("");
};

const api = async (path, options = {}) => {
  const response = await fetch(path, {
    headers: { Accept: "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Error de servidor");
  }
  return response.json();
};

const downloadBackup = async () => {
  const response = await fetch("/api/dashboard/backup", {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || "No se pudo descargar el backup.");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match?.[1] || "bant3d-dashboard-backup.json";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const uploadBackupFile = async (file) => {
  const formData = new FormData();
  formData.append("backupFile", file);
  const response = await fetch("/api/dashboard/backup/import", {
    method: "POST",
    body: formData,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(payload?.error || "No se pudo cargar el backup.");
  }
  return payload;
};

const getStockQty = (itemId) => {
  const parsed = Number(state.stock?.[itemId]);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
};

const stockClassForQty = (qty) => {
  if (qty > 0) return "stock-ok";
  if (qty < 0) return qty <= -3 ? "stock-debt-urgent" : "stock-debt";
  return "stock-empty";
};

const stockColorForQty = (qty) => {
  if (qty > 0) return "#1b9c5a";
  if (qty < 0) return qty <= -3 ? "#000000" : "#1a1a1a";
  return "#c73e3e";
};

const applySelectStockStyle = (select) => {
  select.classList.remove("stock-ok", "stock-empty", "stock-debt", "stock-debt-urgent");
  const selected = select.options[select.selectedIndex];
  if (!selected?.value) return;
  const qty = getStockQty(selected.value);
  select.classList.add(stockClassForQty(qty));
};

const renderStorageSelect = () => {
  document.querySelectorAll(".order-item-select").forEach((select) => {
    const current = select.value;
    select.innerHTML = '<option value="">Selecciona articulo de Storage</option>';
    state.storageItems.forEach((item) => {
      const qty = getStockQty(item.id);
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = `${item.title} (${moneyFmt.format(item.price)}) · Stock ${qty}`;
      option.dataset.title = item.title;
      option.dataset.price = item.price;
      option.dataset.stock = String(qty);
      option.className = stockClassForQty(qty);
      option.style.color = stockColorForQty(qty);
      select.appendChild(option);
    });
    if (current) select.value = current;
    applySelectStockStyle(select);
  });
};

const renderPendingOrderItems = () => {
  document.querySelectorAll("[data-pending-channel]").forEach((root) => {
    const channel = root.dataset.pendingChannel;
    const items = pendingOrderItems[channel] || [];
    if (!items.length) {
      root.innerHTML = "<div style='padding:10px'>Sin articulos añadidos al pedido.</div>";
      return;
    }

    const rows = items
      .map((item, index) => {
        const stockQty = item.itemId ? getStockQty(item.itemId) : 0;
        const titleClass = stockClassForQty(stockQty);
        return `
      <tr>
        <td><span class="pending-item-title ${titleClass}">${escapeHtml(item.title)}</span></td>
        <td>${item.qty}</td>
        <td>${moneyFmt.format(item.unitPrice)}</td>
        <td>${moneyFmt.format(item.unitPrice * item.qty)}</td>
        <td><button class="danger" type="button" data-remove-line="${index}" data-pending-channel="${channel}">Quitar</button></td>
      </tr>
    `;
      })
      .join("");
    const total = items.reduce((sum, item) => sum + item.unitPrice * item.qty, 0);
    root.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Articulo</th>
          <th>Cantidad</th>
          <th>Precio unidad</th>
          <th>Total linea</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr>
          <th colspan="3">Total pedido</th>
          <th>${moneyFmt.format(total)}</th>
          <th></th>
        </tr>
      </tfoot>
    </table>
  `;
  });
};

const resetStorageFormMode = () => {
  const form = $("#storageForm");
  if (!form) return;
  $("#storageEditId").value = "";
  $("#storageFormTitle").textContent = "Nuevo articulo";
  $("#storageFormHint").hidden = true;
  $("#storageSubmitBtn").textContent = "Guardar articulo";
  $("#storageCancelEditBtn").hidden = true;
  form.reset();
};

const startStorageEdit = (itemId) => {
  const item = state.storageItems.find((row) => row.id === itemId);
  if (!item) return;
  const form = $("#storageForm");
  $("#storageEditId").value = item.id;
  form.title.value = item.title || "";
  form.price.value = item.price ?? "";
  form.description.value = item.description || "";
  form.image.value = "";
  $("#storageFormTitle").textContent = "Editar articulo";
  $("#storageFormHint").hidden = false;
  $("#storageSubmitBtn").textContent = "Guardar cambios";
  $("#storageCancelEditBtn").hidden = false;
  document.querySelector('.tab[data-tab="storage"]')?.click();
  form.scrollIntoView({ behavior: "smooth", block: "start" });
  form.title.focus();
};

const renderStorage = () => {
  const root = $("#storageList");
  root.innerHTML = "";
  state.storageItems.forEach((item) => {
    const card = document.createElement("article");
    card.className = "storage-item";
    card.innerHTML = `
      <img src="${escapeHtml(item.imageUrl || "")}" alt="${escapeHtml(item.title)}" />
      <div class="storage-content">
        <h3>${escapeHtml(item.title)}</h3>
        <p>${escapeHtml(item.description || "-")}</p>
        <strong>${moneyFmt.format(item.price)}</strong>
        <div>
          <label class="storage-visibility">
            <input
              type="checkbox"
              data-storage-hidden="${item.id}"
              ${item.hidden ? "checked" : ""}
            />
            Ocultar en tienda
          </label>
          <div class="storage-actions">
            <button class="edit" data-edit-storage="${item.id}" type="button">EDITAR</button>
            <button class="danger" data-remove-storage="${item.id}" type="button">Eliminar</button>
          </div>
        </div>
      </div>
    `;
    root.appendChild(card);
  });
};

const getStockSearchQuery = () => String($("#stockSearch")?.value || "").trim().toLowerCase();

const stockPriorityLabel = (qty) => {
  if (qty < 0) return `<span class="stock-priority">Fabricar ${Math.abs(qty)}</span>`;
  if (qty === 0) return `<span class="stock-priority stock-priority-zero">Sin stock</span>`;
  return "";
};

const compareStockRows = (a, b) => {
  // Negativos primero (más deuda = más prioridad), luego 0, luego positivos.
  if (a.qty < 0 && b.qty >= 0) return -1;
  if (b.qty < 0 && a.qty >= 0) return 1;
  if (a.qty < 0 && b.qty < 0) return a.qty - b.qty;
  if (a.qty === 0 && b.qty !== 0) return -1;
  if (b.qty === 0 && a.qty !== 0) return 1;
  return a.item.title.localeCompare(b.item.title, "es", { sensitivity: "base" });
};

const getStockRowsForDisplay = () => {
  const query = getStockSearchQuery();
  const rows = state.storageItems.map((item) => ({ item, qty: getStockQty(item.id) }));
  if (!query) {
    return rows.sort(compareStockRows);
  }
  const matched = [];
  const rest = [];
  rows.forEach((row) => {
    if (String(row.item.title || "").toLowerCase().includes(query)) matched.push(row);
    else rest.push(row);
  });
  matched.sort(compareStockRows);
  // Con búsqueda: solo coincidencias, ordenadas por prioridad de stock.
  return matched;
};

const patchStockRow = (itemId, qty) => {
  const row = document.querySelector(`[data-stock-row="${itemId}"]`);
  if (!row) {
    renderStock();
    return;
  }
  const nameClass = stockClassForQty(qty);
  const article = row.querySelector(".stock-article");
  const available = row.querySelector("[data-stock-available]");
  const input = row.querySelector(`[data-stock-qty="${itemId}"]`);
  if (article) {
    article.classList.remove("stock-ok", "stock-empty", "stock-debt", "stock-debt-urgent");
    article.classList.add(nameClass);
  }
  if (available) {
    available.className = nameClass;
    available.innerHTML = `<span class="stock-qty">${qty}</span> ${stockPriorityLabel(qty)}`;
  }
  if (input && document.activeElement !== input) {
    input.value = String(qty);
  }
};

const renderStock = () => {
  const root = $("#stockList");
  if (!state.storageItems.length) {
    root.innerHTML = "<div style='padding:10px'>Sin articulos en Storage. Añade productos y aparecerán aquí.</div>";
    return;
  }

  const displayRows = getStockRowsForDisplay();
  if (!displayRows.length) {
    root.innerHTML = "<div style='padding:10px'>Ningun articulo coincide con la busqueda.</div>";
    return;
  }

  const rows = displayRows
    .map(({ item, qty }) => {
      const nameClass = stockClassForQty(qty);
      const thumb = item.imageUrl
        ? `<img class="stock-thumb" src="${escapeHtml(item.imageUrl)}" alt="" loading="lazy" />`
        : `<span class="stock-thumb stock-thumb-empty" aria-hidden="true"></span>`;
      return `
      <tr data-stock-row="${item.id}">
        <td>
          <div class="stock-article ${nameClass}">
            ${thumb}
            <span class="stock-name">${escapeHtml(item.title)}</span>
          </div>
        </td>
        <td>
          <div class="stock-controls">
            <button type="button" data-stock-delta="${item.id}" data-delta="-1" aria-label="Quitar unidad">−</button>
            <input
              type="number"
              step="1"
              value="${qty}"
              data-stock-qty="${item.id}"
              aria-label="Cantidad en stock"
            />
            <button type="button" data-stock-delta="${item.id}" data-delta="1" aria-label="Añadir unidad">+</button>
          </div>
        </td>
        <td class="${nameClass}" data-stock-available>
          <span class="stock-qty">${qty}</span> ${stockPriorityLabel(qty)}
        </td>
      </tr>
    `;
    })
    .join("");

  root.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Articulo</th>
          <th>Ajustar</th>
          <th>Disponible</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
};

const buildOrderChecks = (order) => `
  <label><input type="checkbox" data-status="${order.id}" data-key="done" ${
  order.status?.done ? "checked" : ""
}/> Hecho</label>
  <label><input type="checkbox" data-status="${order.id}" data-key="sent" ${
  order.status?.sent ? "checked" : ""
}/> Enviado</label>
  <label><input type="checkbox" data-status="${order.id}" data-key="paid" ${
  order.status?.paid ? "checked" : ""
}/> Cobrado</label>
`;

const renderOrders = () => {
  document.querySelectorAll("[data-orders-channel]").forEach((root) => {
    const channel = root.dataset.ordersChannel;
    const orders = state.orders.filter((order) =>
      channel === "fiscal" ? isFiscalOrder(order) : !isFiscalOrder(order)
    );
    const rows = orders
      .map(
        (order) => `
      <tr>
        <td>${formatOrderDate(order)}</td>
        ${channel === "fiscal" ? `<td>${escapeHtml(platformLabel(order))}</td>` : ""}
        <td class="items-cell"><div class="items-stack">${renderOrderItemsBlock(order)}</div></td>
        <td>${moneyFmt.format(getOrderTotal(order))}</td>
        <td>${buildOrderChecks(order)}</td>
        <td>${escapeHtml(order.notes || "-")}</td>
        <td><button class="danger" type="button" data-remove-order="${order.id}">Eliminar</button></td>
      </tr>
    `
      )
      .join("");
    const empty = `<tr><td colspan="${channel === "fiscal" ? 7 : 6}">Sin pedidos en esta lista.</td></tr>`;
    root.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Fecha</th>
          ${channel === "fiscal" ? "<th>Plataforma</th>" : ""}
          <th>Articulo</th>
          <th>Precio</th>
          <th>Estado</th>
          <th>Notas</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${rows || empty}</tbody>
    </table>
  `;
  });
};

const renderMovements = () => {
  const incomeRoot = $("#incomeRows");
  const expenseRoot = $("#expensesList");
  const paidOrders = state.orders.filter(
    (order) => isFiscalOrder(order) && Boolean(order?.status?.paid)
  );
  const incomeRows = paidOrders
    .map(
      (order) => `
    <tr>
      <td>${formatOrderDate(order)}</td>
      <td>${escapeHtml(platformLabel(order))}</td>
      <td class="items-cell"><div class="items-stack">${renderOrderItemsBlock(order)}</div></td>
      <td>${moneyFmt.format(getOrderTotal(order))}</td>
    </tr>
  `
    )
    .join("");
  incomeRoot.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Fecha</th>
          <th>Plataforma</th>
          <th>Pedido</th>
          <th>Importe</th>
        </tr>
      </thead>
      <tbody>${
        incomeRows ||
        "<tr><td colspan='4'>Sin pedidos cobrados de Vinted o Wallapop.</td></tr>"
      }</tbody>
    </table>
  `;

  const expenseRows = state.expenses
    .map(
      (row) => `
    <tr>
      <td>${escapeHtml(row.title)}</td>
      <td>${moneyFmt.format(row.amount)}</td>
      <td><label class="checks"><input type="checkbox" data-expense-sin-iva="${row.id}" ${
        row.sinIva ? "checked" : ""
      }/> Sin IVA</label></td>
      <td><button class="danger" type="button" data-remove-expense="${row.id}">Eliminar</button></td>
    </tr>
  `
    )
    .join("");
  expenseRoot.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Gasto</th>
          <th>Importe</th>
          <th>IVA</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${expenseRows}</tbody>
    </table>
  `;
};

const renderSummary = () => {
  const totals = state.summary?.totals || {};
  $("#totalIncome").textContent = moneyFmt.format(totals.income || 0);
  $("#totalExpense").textContent = moneyFmt.format(totals.expense || 0);
  $("#totalBalance").textContent = moneyFmt.format(totals.balance || 0);
  $("#paidOrders").textContent = totals.paidOrders || 0;

  const chartCtx = $("#resumeChart");
  if (resumeChart) {
    resumeChart.destroy();
  }
  resumeChart = new Chart(chartCtx, {
    type: "bar",
    data: {
      labels: ["Ingresos", "Gastos", "Balance"],
      datasets: [
        {
          label: "EUR",
          data: [totals.income || 0, totals.expense || 0, totals.balance || 0],
          backgroundColor: ["#1b9c5a", "#c73e3e", "#314ce0"],
        },
      ],
    },
    options: {
      responsive: true,
      plugins: { legend: { display: false } },
    },
  });
};

const MS_DAY = 24 * 60 * 60 * 1000;
const MS_MONTH = 30.44 * MS_DAY;

const parseMonthStart = (value) => {
  const match = String(value || "").match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!year || month < 1 || month > 12) return null;
  return new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
};

const parseMonthEnd = (value) => {
  const start = parseMonthStart(value);
  if (!start) return null;
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0, 23, 59, 59, 999));
};

const resolvePrevencionRange = () => {
  const mode = $("#prevencionRange").value;
  const now = new Date();
  if (mode === "all") {
    return { start: null, end: null, label: "todo el histórico" };
  }
  if (mode === "last3" || mode === "last6") {
    const months = mode === "last3" ? 3 : 6;
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));
    return { start, end, label: `últimos ${months} meses` };
  }
  if (mode === "custom") {
    const from = $("#prevencionFrom").value;
    const to = $("#prevencionTo").value;
    const start = parseMonthStart(from);
    const end = parseMonthEnd(to);
    if (!start || !end || start > end) {
      throw new Error("Indica un rango Desde/Hasta válido.");
    }
    return { start, end, label: `${from} → ${to}` };
  }
  const year = Number($("#prevencionYear").value);
  if (!year) throw new Error("Indica un año válido.");
  return {
    start: new Date(Date.UTC(year, 0, 1, 0, 0, 0)),
    end: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)),
    label: `año ${year}`,
  };
};

const orderInRange = (order, range) => {
  const iso = order?.createdAt || order?.updatedAt;
  if (!iso) return !range.start && !range.end;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  if (range.start && date < range.start) return false;
  if (range.end && date > range.end) return false;
  return true;
};

const formatMonthsLabel = (months) => {
  const value = Math.max(1, Math.round(months * 10) / 10);
  if (value === 1) return "1 mes";
  return `${value} meses`;
};

const buildPrevencionRows = (range) => {
  const storageById = new Map(state.storageItems.map((item) => [item.id, item]));
  const sales = new Map();

  const ordersInRange = state.orders.filter((order) => orderInRange(order, range));
  ordersInRange.forEach((order) => {
    const orderDate = new Date(order?.createdAt || order?.updatedAt || 0);
    normalizeOrderItems(order).forEach((line) => {
      const storage = line.itemId ? storageById.get(line.itemId) : null;
      const key = line.itemId || `title:${line.title.toLowerCase()}`;
      if (!sales.has(key)) {
        sales.set(key, {
          key,
          itemId: line.itemId || null,
          title: storage?.title || line.title,
          imageUrl: storage?.imageUrl || "",
          total: 0,
          recent: 0,
          first: null,
          last: null,
        });
      }
      const row = sales.get(key);
      row.total += line.qty;
      if (!Number.isNaN(orderDate.getTime())) {
        if (!row.first || orderDate < row.first) row.first = orderDate;
        if (!row.last || orderDate > row.last) row.last = orderDate;
      }
    });
  });

  const analysisEnd = range.end || new Date();
  const recentStart = new Date(analysisEnd.getTime() - 60 * MS_DAY);

  ordersInRange.forEach((order) => {
    const orderDate = new Date(order?.createdAt || order?.updatedAt || 0);
    if (Number.isNaN(orderDate.getTime()) || orderDate < recentStart) return;
    normalizeOrderItems(order).forEach((line) => {
      const key = line.itemId || `title:${line.title.toLowerCase()}`;
      const row = sales.get(key);
      if (row) row.recent += line.qty;
    });
  });

  const rows = [...sales.values()]
    .filter((row) => row.total > 0)
    .map((row) => {
      // Ritmo durante el tiempo en que ese artículo se ha estado vendiendo.
      const spanMs = row.first && row.last ? Math.max(MS_DAY, row.last - row.first + MS_DAY) : MS_MONTH;
      const activeMonths = Math.max(1, spanMs / MS_MONTH);
      const avgPerMonth = row.total / activeMonths;
      // Ventana reciente fija (~2 meses) para detectar si el mercado pide esto ahora.
      const recentMonths = Math.max(0.5, Math.min(2, activeMonths));
      const recentPerMonth = row.recent / recentMonths;
      const trendRatio = recentPerMonth / Math.max(avgPerMonth, 0.1);
      const recentShare = row.recent / row.total;

      // Stock ideal: ~2 meses del ritmo medio (colchón típico de fabricación pequeña).
      const stockIdeal = Math.max(1, Math.ceil(avgPerMonth * 2));

      let motivo = "Demanda estable en el periodo";
      let stockMinimo = 3;
      let stockRecomendado = Math.max(1, Math.ceil(avgPerMonth * 0.75));
      if (trendRatio >= 1.25 || (recentShare >= 0.55 && row.recent >= 3)) {
        // Alta: ~1 mes del ritmo reciente (prioridad de fabricación).
        motivo = "Alta demanda reciente";
        stockMinimo = Math.min(5, Math.max(4, Math.ceil(Math.min(avgPerMonth, 5))));
        stockRecomendado = Math.max(2, Math.ceil(Math.max(avgPerMonth, recentPerMonth) * 1));
      } else if (trendRatio <= 0.6 || row.recent === 0) {
        // Baja: ~0,5 meses del ritmo medio (mantener mínimo, no sobreproducir).
        motivo = "Baja demanda en el tiempo";
        stockMinimo = row.total >= 5 ? 2 : 1;
        stockRecomendado = Math.max(1, Math.ceil(avgPerMonth * 0.5));
      } else {
        stockMinimo = Math.min(4, Math.max(2, Math.ceil(Math.min(avgPerMonth, 4))));
      }
      stockMinimo = Math.min(5, Math.max(1, stockMinimo));
      stockRecomendado = Math.max(stockMinimo, Math.min(stockRecomendado, Math.max(stockIdeal, 3)));

      const stockActual = row.itemId ? getStockQty(row.itemId) : 0;
      const delta = stockRecomendado - stockActual;
      let estado = "OK";
      let estadoClass = "prevencion-status-ok";
      if (stockActual < stockMinimo) {
        estado = `Bajo mínimo (−${stockMinimo - stockActual})`;
        estadoClass = "prevencion-status-low";
      } else if (delta >= 2) {
        estado = `Faltan ${delta}`;
        estadoClass = "prevencion-status-low";
      } else if (delta <= -3) {
        estado = `Sobran ${Math.abs(delta)}`;
        estadoClass = "prevencion-status-high";
      }

      return {
        ...row,
        activeMonths,
        stockActual,
        stockMinimo,
        stockIdeal,
        stockRecomendado,
        motivo,
        estado,
        estadoClass,
        priority: stockActual < stockMinimo ? stockMinimo - stockActual + 100 : delta,
      };
    });

  return { rows, ordersCount: ordersInRange.length };
};

const prevencionState = {
  rows: [],
  range: null,
  ordersCount: 0,
  sortKey: "total",
  sortDir: "desc",
};

const prevencionSortValue = (row, key) => {
  switch (key) {
    case "title":
      return String(row.title || "").toLowerCase();
    case "total":
      return Number(row.total) || 0;
    case "activeMonths":
      return Number(row.activeMonths) || 0;
    case "stockActual":
      return Number(row.stockActual) || 0;
    case "stockMinimo":
      return Number(row.stockMinimo) || 0;
    case "stockIdeal":
      return Number(row.stockIdeal) || 0;
    case "stockRecomendado":
      return Number(row.stockRecomendado) || 0;
    case "motivo":
      return String(row.motivo || "").toLowerCase();
    case "estado":
      return Number(row.priority) || 0;
    default:
      return Number(row.total) || 0;
  }
};

const sortPrevencionRows = (rows, sortKey, sortDir) => {
  const dir = sortDir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = prevencionSortValue(a, sortKey);
    const vb = prevencionSortValue(b, sortKey);
    if (typeof va === "string" || typeof vb === "string") {
      const cmp = String(va).localeCompare(String(vb), "es", { sensitivity: "base" });
      if (cmp !== 0) return cmp * dir;
    } else if (va !== vb) {
      return (va - vb) * dir;
    }
    return (b.total || 0) - (a.total || 0);
  });
};

const prevencionSortMark = (key) => {
  if (prevencionState.sortKey !== key) return "";
  return prevencionState.sortDir === "asc" ? " ↑" : " ↓";
};

const renderPrevencionTable = () => {
  const report = $("#prevencionReport");
  const rows = sortPrevencionRows(
    prevencionState.rows,
    prevencionState.sortKey,
    prevencionState.sortDir
  );

  if (!rows.length) {
    report.innerHTML = "<div style='padding:10px'>No hay ventas en ese arco de tiempo.</div>";
    return;
  }

  const body = rows
    .map((row) => {
      const thumb = row.imageUrl
        ? `<img class="stock-thumb" src="${escapeHtml(row.imageUrl)}" alt="" loading="lazy" />`
        : `<span class="stock-thumb stock-thumb-empty" aria-hidden="true"></span>`;
      return `
      <tr>
        <td>
          <div class="prevencion-article">
            ${thumb}
            <span class="stock-name">${escapeHtml(row.title)}</span>
          </div>
        </td>
        <td>${row.total}</td>
        <td>${formatMonthsLabel(row.activeMonths)}</td>
        <td>${row.stockActual}</td>
        <td>${row.stockMinimo}</td>
        <td>${row.stockIdeal}</td>
        <td><strong>${row.stockRecomendado}</strong></td>
        <td class="prevencion-motivo">${escapeHtml(row.motivo)}</td>
        <td class="${row.estadoClass}">${escapeHtml(row.estado)}</td>
      </tr>
    `;
    })
    .join("");

  report.innerHTML = `
    <table class="prevencion-table">
      <thead>
        <tr>
          <th><button type="button" class="prevencion-sort" data-sort="title">Artículo${prevencionSortMark("title")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="total">Total vendido${prevencionSortMark("total")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="activeMonths">Tiempo activo${prevencionSortMark("activeMonths")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="stockActual">Stock actual${prevencionSortMark("stockActual")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="stockMinimo">Stock mínimo${prevencionSortMark("stockMinimo")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="stockIdeal">Stock ideal${prevencionSortMark("stockIdeal")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="stockRecomendado">Stock recomendado${prevencionSortMark("stockRecomendado")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="motivo">Motivo${prevencionSortMark("motivo")}</button></th>
          <th><button type="button" class="prevencion-sort" data-sort="estado">Acción${prevencionSortMark("estado")}</button></th>
        </tr>
      </thead>
      <tbody>${body}</tbody>
    </table>
  `;
};

const renderPrevencionReport = (payload, range) => {
  const summary = $("#prevencionSummary");
  const { rows, ordersCount } = payload;
  const need = rows.filter((row) => row.priority >= 2).length;
  const ok = rows.filter((row) => row.priority < 2 && row.priority > -3).length;
  const excess = rows.filter((row) => row.priority <= -3).length;

  prevencionState.rows = rows;
  prevencionState.range = range;
  prevencionState.ordersCount = ordersCount;
  prevencionState.sortKey = "total";
  prevencionState.sortDir = "desc";

  summary.hidden = false;
  summary.innerHTML = `
    <h3>Estimación realizada</h3>
    <p>
      Periodo analizado: <strong>${escapeHtml(range.label)}</strong>.
      Se pondera más lo vendido en los últimos 60 días. Stock mínimo siempre entre 1 y 5.
      Ideal ≈ 2 meses del ritmo medio; recomendado ≈ 1 mes si hay alta demanda o ≈ 0,5 si baja.
    </p>
    <div class="prevencion-cards">
      <article class="prevencion-card">Pedidos analizados<strong>${ordersCount}</strong></article>
      <article class="prevencion-card">Artículos con ventas<strong>${rows.length}</strong></article>
      <article class="prevencion-card">Prioridad fabricar<strong>${need}</strong></article>
      <article class="prevencion-card">En rango OK<strong>${ok}</strong></article>
      <article class="prevencion-card">Posible exceso<strong>${excess}</strong></article>
    </div>
  `;

  renderPrevencionTable();
};

const syncPrevencionFormFields = () => {
  const mode = $("#prevencionRange").value;
  const yearField = $("#prevencionYearField");
  const customFields = $("#prevencionCustomFields");
  yearField.hidden = mode !== "year";
  customFields.hidden = mode !== "custom";
  $("#prevencionYear").required = mode === "year";
  $("#prevencionFrom").required = mode === "custom";
  $("#prevencionTo").required = mode === "custom";
};

const renderAll = () => {
  renderStorageSelect();
  renderPendingOrderItems();
  renderStorage();
  renderStock();
  renderOrders();
  renderMovements();
  renderSummary();
};

const madridNowParts = () => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const read = (type) => parts.find((part) => part.type === type)?.value || "";
  return { year: Number(read("year")), month: Number(read("month")) };
};

const downloadBilling = async (params) => {
  const response = await fetch(`/api/dashboard/billing?${new URLSearchParams(params)}`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "No se pudo generar el Excel.");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match?.[1] || "bant3d-facturacion.xlsx";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const loadData = async () => {
  const data = await api("/api/dashboard/bootstrap");
  state.storageItems = data.storageItems || [];
  state.orders = data.orders || [];
  state.expenses = data.expenses || [];
  state.stock = data.stock || {};
  state.summary = data.summary || null;
  renderAll();
};

const updateStockQty = async (itemId, qty) => {
  const result = await api(`/api/dashboard/stock/${itemId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ qty }),
  });
  state.stock[itemId] = result.qty;
  // Actualiza la fila in-place: no reordena la lista (evita pulsaciones dobles erróneas).
  patchStockRow(itemId, result.qty);
  renderStorageSelect();
  renderPendingOrderItems();
};

const saveStorage = async (form) => {
  const editId = String($("#storageEditId")?.value || "").trim();
  const fd = new FormData(form);
  fd.delete("editId");
  if (editId) {
    const imageInput = form.image;
    if (!imageInput?.files?.length) {
      fd.delete("image");
    }
    await api(`/api/dashboard/storage/${editId}`, { method: "PATCH", body: fd });
  } else {
    await api("/api/dashboard/storage", { method: "POST", body: fd });
  }
  resetStorageFormMode();
  await loadData();
};

const saveOrder = async (form) => {
  const channel = form.dataset.channel === "restos" ? "restos" : "fiscal";
  const items = pendingOrderItems[channel] || [];
  if (!items.length) {
    throw new Error("Añade al menos un articulo al pedido.");
  }
  const body = {
    items: items.map((item) => ({
      itemId: item.itemId || null,
      title: item.title,
      unitPrice: Number(item.unitPrice),
      qty: Number(item.qty),
    })),
    notes: form.notes.value,
    channel,
    platform: channel === "fiscal" ? form.platform.value : "restos",
    status: {
      done: form.done.checked,
      sent: form.sent.checked,
      paid: form.paid.checked,
    },
  };
  await api("/api/dashboard/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  pendingOrderItems[channel] = [];
  form.reset();
  form.querySelector(".order-qty").value = "1";
  renderPendingOrderItems();
  await loadData();
};

const saveExpense = async (form) => {
  const body = {
    title: form.title.value,
    amount: Number(form.amount.value),
    sinIva: form.sinIva.checked,
  };
  await api("/api/dashboard/expenses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  form.reset();
  await loadData();
};

const wireTabs = () => {
  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((tab) => tab.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((panel) => panel.classList.remove("active"));
      button.classList.add("active");
      $("#tab-" + button.dataset.tab).classList.add("active");
    });
  });
};

const wireForms = () => {
  $("#storageForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await saveStorage(event.currentTarget);
    } catch (error) {
      alert(error.message);
    }
  });
  $("#storageCancelEditBtn").addEventListener("click", () => {
    resetStorageFormMode();
  });

  document.querySelectorAll(".order-form").forEach((form) => {
    const channel = form.dataset.channel === "restos" ? "restos" : "fiscal";
    form.querySelector(".add-order-line").addEventListener("click", () => {
      try {
        const select = form.querySelector(".order-item-select");
        const selected = select.options[select.selectedIndex];
        if (!selected || !selected.value) {
          throw new Error("Selecciona un articulo de Storage.");
        }
        const priceInput = form.querySelector(".order-price");
        const qtyInput = form.querySelector(".order-qty");
        const unitPrice = Number(priceInput.value || selected.dataset.price || 0);
        const qty = Math.max(1, Math.floor(Number(qtyInput.value || 1)));
        if (unitPrice <= 0) {
          throw new Error("El precio de venta debe ser mayor que 0.");
        }
        const bucket = pendingOrderItems[channel];
        const existing = bucket.find(
          (item) => item.itemId === selected.value && Number(item.unitPrice) === Number(unitPrice)
        );
        if (existing) {
          existing.qty += qty;
        } else {
          bucket.push({
            itemId: selected.value,
            title: selected.dataset.title || selected.textContent,
            unitPrice,
            qty,
          });
        }
        qtyInput.value = "1";
        renderPendingOrderItems();
      } catch (error) {
        alert(error.message);
      }
    });

    form.querySelector(".order-item-select").addEventListener("change", (event) => {
      const select = event.currentTarget;
      const selected = select.options[select.selectedIndex];
      applySelectStockStyle(select);
      if (!selected || !selected.value) return;
      form.querySelector(".order-price").value = selected.dataset.price || "";
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        await saveOrder(event.currentTarget);
      } catch (error) {
        alert(error.message);
      }
    });
  });

  $("#expenseForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await saveExpense(event.currentTarget);
    } catch (error) {
      alert(error.message);
    }
  });

  const today = madridNowParts();
  const currentQuarter = Math.floor((today.month - 1) / 3) + 1;
  $("#billingMonth").value = `${today.year}-${String(today.month).padStart(2, "0")}`;
  $("#billingQuarter").value = String(currentQuarter);
  $("#billingQuarterYear").value = String(today.year);
  $("#billingYear").value = String(today.year);
  $("#prevencionYear").value = String(today.year);
  $("#prevencionFrom").value = `${today.year}-01`;
  $("#prevencionTo").value = `${today.year}-${String(today.month).padStart(2, "0")}`;
  syncPrevencionFormFields();
  $("#prevencionRange").addEventListener("change", syncPrevencionFormFields);
  $("#stockSearch").addEventListener("input", () => {
    renderStock();
  });
  $("#prevencionForm").addEventListener("submit", (event) => {
    event.preventDefault();
    try {
      const range = resolvePrevencionRange();
      const payload = buildPrevencionRows(range);
      renderPrevencionReport(payload, range);
    } catch (error) {
      alert(error.message);
    }
  });
  $("#prevencionReport").addEventListener("click", (event) => {
    const button = event.target.closest(".prevencion-sort");
    if (!button) return;
    const sortKey = button.dataset.sort;
    if (!sortKey || !prevencionState.rows.length) return;
    if (prevencionState.sortKey === sortKey) {
      prevencionState.sortDir = prevencionState.sortDir === "desc" ? "asc" : "desc";
    } else {
      prevencionState.sortKey = sortKey;
      prevencionState.sortDir = "desc";
    }
    renderPrevencionTable();
  });

  $("#billingMonthForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const [year, month] = event.currentTarget.month.value.split("-");
    try {
      await downloadBilling({ period: "month", year, month: String(Number(month)) });
    } catch (error) {
      alert(error.message);
    }
  });
  $("#billingQuarterForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await downloadBilling({
        period: "quarter",
        year: event.currentTarget.year.value,
        quarter: event.currentTarget.quarter.value,
      });
    } catch (error) {
      alert(error.message);
    }
  });
  $("#billingYearForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await downloadBilling({ period: "year", year: event.currentTarget.year.value });
    } catch (error) {
      alert(error.message);
    }
  });
};

const wireListActions = () => {
  document.body.addEventListener("click", async (event) => {
    const storageId = event.target.dataset.removeStorage;
    const editStorageId = event.target.dataset.editStorage;
    const orderId = event.target.dataset.removeOrder;
    const expenseId = event.target.dataset.removeExpense;
    const removeLine = event.target.dataset.removeLine;
    const stockItemId = event.target.dataset.stockDelta;
    try {
      if (removeLine !== undefined) {
        const channel = event.target.dataset.pendingChannel;
        if (pendingOrderItems[channel]) {
          pendingOrderItems[channel].splice(Number(removeLine), 1);
          renderPendingOrderItems();
        }
      }
      if (stockItemId) {
        const delta = Number(event.target.dataset.delta || 0);
        const nextQty = getStockQty(stockItemId) + delta;
        await updateStockQty(stockItemId, nextQty);
      }
      if (editStorageId) {
        startStorageEdit(editStorageId);
      }
      if (storageId) {
        await api(`/api/dashboard/storage/${storageId}`, { method: "DELETE" });
        if ($("#storageEditId")?.value === storageId) {
          resetStorageFormMode();
        }
        await loadData();
      }
      if (orderId) {
        await api(`/api/dashboard/orders/${orderId}`, { method: "DELETE" });
        await loadData();
      }
      if (expenseId) {
        await api(`/api/dashboard/expenses/${expenseId}`, { method: "DELETE" });
        await loadData();
      }
    } catch (error) {
      alert(error.message);
    }
  });

  document.body.addEventListener("change", async (event) => {
    const stockQtyId = event.target.dataset.stockQty;
    if (stockQtyId) {
      try {
        const parsed = Number(event.target.value);
        const nextQty = Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
        event.target.value = String(nextQty);
        await updateStockQty(stockQtyId, nextQty);
      } catch (error) {
        event.target.value = String(getStockQty(stockQtyId));
        alert(error.message);
      }
      return;
    }

    const expenseSinIvaId = event.target.dataset.expenseSinIva;
    if (expenseSinIvaId) {
      try {
        await api(`/api/dashboard/expenses/${expenseSinIvaId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sinIva: event.target.checked }),
        });
        await loadData();
      } catch (error) {
        event.target.checked = !event.target.checked;
        alert(error.message);
      }
      return;
    }

    const storageHiddenId = event.target.dataset.storageHidden;
    if (storageHiddenId) {
      try {
        await api(`/api/dashboard/storage/${storageHiddenId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hidden: event.target.checked }),
        });
        await loadData();
      } catch (error) {
        event.target.checked = !event.target.checked;
        alert(error.message);
      }
      return;
    }

    const orderId = event.target.dataset.status;
    const key = event.target.dataset.key;
    if (!orderId || !key) return;
    const order = state.orders.find((row) => row.id === orderId);
    if (!order) return;
    const status = {
      done: key === "done" ? event.target.checked : !!order.status?.done,
      sent: key === "sent" ? event.target.checked : !!order.status?.sent,
      paid: key === "paid" ? event.target.checked : !!order.status?.paid,
    };
    try {
      await api(`/api/dashboard/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      await loadData();
    } catch (error) {
      alert(error.message);
    }
  });
};

const bootstrap = async () => {
  wireTabs();
  wireForms();
  wireListActions();
  $("#refreshBtn").addEventListener("click", () => loadData());
  $("#downloadBackupBtn").addEventListener("click", async () => {
    try {
      await downloadBackup();
    } catch (error) {
      alert(error.message);
    }
  });
  $("#uploadBackupBtn").addEventListener("click", () => {
    $("#backupFileInput").click();
  });
  $("#backupFileInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const confirmed = confirm(
      "Vas a sobrescribir todos los datos actuales (storage, stock, pedidos y gastos). ¿Continuar?"
    );
    if (!confirmed) {
      event.target.value = "";
      return;
    }
    try {
      const result = await uploadBackupFile(file);
      alert(result?.message || "Backup cargado correctamente.");
      await loadData();
    } catch (error) {
      alert(error.message);
    } finally {
      event.target.value = "";
    }
  });
  await loadData();
};

bootstrap().catch((error) => {
  alert(error.message);
});
