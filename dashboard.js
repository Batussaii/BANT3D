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

const getStockQty = (itemId) => Math.max(0, Math.floor(Number(state.stock?.[itemId]) || 0));

const stockClassForQty = (qty) => (qty > 0 ? "stock-ok" : "stock-empty");

const applySelectStockStyle = (select) => {
  select.classList.remove("stock-ok", "stock-empty");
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
      option.style.color = qty > 0 ? "#1b9c5a" : "#c73e3e";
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

const renderStorage = () => {
  const root = $("#storageList");
  root.innerHTML = "";
  state.storageItems.forEach((item) => {
    const card = document.createElement("article");
    card.className = "storage-item";
    card.innerHTML = `
      <img src="${item.imageUrl || ""}" alt="${item.title}" />
      <div class="storage-content">
        <h3>${item.title}</h3>
        <p>${item.description || "-"}</p>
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
          <button class="danger" data-remove-storage="${item.id}" type="button">Eliminar</button>
        </div>
      </div>
    `;
    root.appendChild(card);
  });
};

const renderStock = () => {
  const root = $("#stockList");
  if (!state.storageItems.length) {
    root.innerHTML = "<div style='padding:10px'>Sin articulos en Storage. Añade productos y aparecerán aquí.</div>";
    return;
  }

  const rows = state.storageItems
    .map((item) => {
      const qty = getStockQty(item.id);
      const nameClass = stockClassForQty(qty);
      const thumb = item.imageUrl
        ? `<img class="stock-thumb" src="${escapeHtml(item.imageUrl)}" alt="" loading="lazy" />`
        : `<span class="stock-thumb stock-thumb-empty" aria-hidden="true"></span>`;
      return `
      <tr>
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
              min="0"
              step="1"
              value="${qty}"
              data-stock-qty="${item.id}"
              aria-label="Cantidad en stock"
            />
            <button type="button" data-stock-delta="${item.id}" data-delta="1" aria-label="Añadir unidad">+</button>
          </div>
        </td>
        <td class="${nameClass}"><span class="stock-qty">${qty}</span></td>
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
  renderStock();
  renderStorageSelect();
  renderPendingOrderItems();
};

const saveStorage = async (form) => {
  const fd = new FormData(form);
  await api("/api/dashboard/storage", { method: "POST", body: fd });
  form.reset();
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
        const nextQty = Math.max(0, getStockQty(stockItemId) + delta);
        await updateStockQty(stockItemId, nextQty);
      }
      if (storageId) {
        await api(`/api/dashboard/storage/${storageId}`, { method: "DELETE" });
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
        const nextQty = Math.max(0, Math.floor(Number(event.target.value) || 0));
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
