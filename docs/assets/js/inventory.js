// Use the project URL and publishable (or legacy anon) key, never a secret key.
const supabaseConfig = { url: 'https://lqbhaywypsmgklgxnwxl.supabase.co', key: 'sb_publishable_DKu0Q12YHLtGr_T84z5G-g_kp8tsvKP' };

const selectMeasureCanvas = document.createElement('canvas');
const selectMeasureContext = selectMeasureCanvas.getContext('2d');

const $ = id => document.getElementById(id);

let data = [];
let dataQuery = '';
let searchTimer = null;
let searchLoading = false;
let busy = false;
let demoMode = false;
let refreshPending = false;
const authRequestFetch = async (input, options = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.includes('/auth/v1/token') && !url.includes('/auth/v1/signup')) return fetch(input, options);
  const controller = new AbortController();
  const originalSignal = options.signal || (typeof input === 'object' ? input.signal : null);
  const abort = () => controller.abort();
  if (originalSignal?.aborted) abort();
  else originalSignal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 20000);
  try {
    return await fetch(input, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    originalSignal?.removeEventListener('abort', abort);
  }
};
const client = window.supabase?.createClient(supabaseConfig.url, supabaseConfig.key, { global: { fetch: authRequestFetch } });
let currentUserId = null;
let activeInventoryOwnerId = null;
let inventoryContexts = [];
let sessionEpoch = 0;
let editingName = null;
let editingId = null;
let autosaveTimer = null;
let autosavePromise = null;
let lastSavedEdit = null;
let sortColumn = 'status';
let sortDirection = 1;
let selectedGroupKey;
let lastGroups = [];
let lowStockOnly = false;
let purchaseOrders = [];
let purchaseOrdersError = '';
let showFutureOnHand = true;
let futureCutoff = null;
function renderFutureTimeline() {
  const hasDatedOrders = purchaseOrders.some(po => /^\d{4}-\d{2}-\d{2}$/.test(po.expected_date || ''));
  const container = $('futureTimeline');
  container.hidden = !showFutureOnHand || Boolean(purchaseOrdersError) || !hasDatedOrders;
  if (container.hidden) closeFutureCalendar();
  if (!hasDatedOrders) { futureCutoff = null; $('futureCalendarDate').value = ''; }
  const label = futureCutoff === null ? 'All orders' : `Through ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${futureCutoff}T12:00:00`))}`;
  $('futureTimelineValue').textContent = label;
  if (futureCutoff) $('futureCalendarDate').value = futureCutoff;
}
function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function updateOverdueOrders() {
  const today = localDateKey();
  const count = purchaseOrdersError ? 0 : purchaseOrders.filter(po => po.expected_date && po.expected_date < today).length;
  const badge = $('overdueOrderBadge');
  badge.hidden = count === 0;
  badge.textContent = count;
  $('purchaseOrdersButton').setAttribute('aria-label', count ? `Orders, ${count} overdue` : 'Orders');
  const noticeElement = $('overdueOrderNotice');
  noticeElement.hidden = count === 0;
  noticeElement.textContent = count ? `${count} ${count === 1 ? 'order is' : 'orders are'} past the expected date.` : '';
}

const safe = value =>
  String(value).replace(
    /[&<>"']/g,
    character =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[character])
  );

const fitSelectToSelectedOption = select => {
  const option = select.selectedOptions[0];

  if (!option || !selectMeasureContext) {
    select.style.width = 'auto';
    return;
  }

  const style = getComputedStyle(select);
  selectMeasureContext.font = style.font;
  const horizontalSpace =
    parseFloat(style.paddingLeft) +
    parseFloat(style.paddingRight) +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.borderRightWidth);
  const textWidth = selectMeasureContext.measureText(option.textContent).width;
  select.style.width = `${Math.ceil(textWidth + horizontalSpace)}px`;
};

const fitGroupSelect = () => fitSelectToSelectedOption($('groupSelect'));
const fitInventorySelect = () => fitSelectToSelectedOption($('inventoryOwnerSelect'));

const minConversionFactor = 0.000001;
const maxConversionFactor = 2147483647;
const validConversionFactor = value =>
  Number.isFinite(value) && value >= minConversionFactor && value <= maxConversionFactor;
const order = item =>
  item.current == null || item.goal == null
    ? null
    : Math.max(0, item.goal - item.current / item.conversion_factor);
const formatOrderQuantity = value =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
const futureUnitKey = itemId => `inventra:future-unit:${currentUserId}:${activeInventoryOwnerId}:${itemId}`;
function futureUnitPreference(itemId) {
  try { return localStorage.getItem(futureUnitKey(itemId)) === 'order' ? 'order' : 'on_hand'; }
  catch { return 'on_hand'; }
}
function futureDisplay(item) {
  if (item.current == null || purchaseOrdersError) return { value: '—', unit: '' };
  let value = item.current + purchaseOrders.filter(po => String(po.item_id) === String(item.id) && (futureCutoff === null || (po.expected_date && po.expected_date <= futureCutoff))).reduce((sum, po) => sum + po.on_hand_quantity, 0);
  const inOrderUnits = futureUnitPreference(item.id) === 'order';
  if (inOrderUnits) value /= item.conversion_factor;
  const rounded = Number(value.toFixed(4));
  return { value: `${Math.abs(value - rounded) > 1e-9 ? '≈' : ''}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 }).format(value)}`, unit: inOrderUnits ? (item.order_unit || item.unit) : item.unit };
}
const stockStatus = item =>
  order(item) == null ? null : order(item)
    ? item.current
      ? 'Low'
      : 'Out'
    : 'Good';
const stockStatusPriority = {
  Out: 0,
  Low: 1,
  Good: 2,
  untracked: 3,
};
const valid = value =>
  Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
const normalizeItems = items =>
  items.map(item => {
    const conversionFactor = Number(item.conversion_factor);
    if (!validConversionFactor(conversionFactor)) {
      throw new Error(`Item "${item.name}" has an invalid conversion factor.`);
    }
    return {
      ...item,
      group: typeof item.group === 'string' ? item.group : '',
      unit: typeof item.unit === 'string' ? item.unit : '',
      order_unit: typeof item.order_unit === 'string' ? item.order_unit : '',
      conversion_factor: conversionFactor,
    };
  });
const sortComparators = {
  name: (a, b) =>
    a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
      numeric: true,
    }),
  current: (a, b) => (a.current ?? Infinity) - (b.current ?? Infinity) || 0,
  order: (a, b) => (order(a) ?? Infinity) - (order(b) ?? Infinity) || 0,
  status: (a, b) =>
    stockStatusPriority[stockStatus(a) ?? 'untracked'] -
    stockStatusPriority[stockStatus(b) ?? 'untracked'],
};

function notice(message, state = 'error') {
  const noticeElement = $('notice');
  noticeElement.textContent = message;
  if (message) noticeElement.dataset.state = state;
  else delete noticeElement.dataset.state;
}

function restoreGroupSelection(userId, inventoryOwnerId = userId) {
  try {
    const key = inventoryOwnerId === userId
      ? `inventra:selected-group:${userId}`
      : `inventra:selected-group:${userId}:${inventoryOwnerId}`;
    return localStorage.getItem(key) || undefined;
  } catch (error) {
    notice(`Could not restore your saved group: ${error.message}`);
    return undefined;
  }
}

function saveGroupSelection() {
  if (!currentUserId || selectedGroupKey === undefined) return;
  try {
    const key = activeInventoryOwnerId === currentUserId
      ? `inventra:selected-group:${currentUserId}`
      : `inventra:selected-group:${currentUserId}:${activeInventoryOwnerId}`;
    localStorage.setItem(key, selectedGroupKey);
  } catch (error) {
    notice(`Could not save your group selection: ${error.message}`);
  }
}

function restoreInventorySelection(userId) {
  try {
    return localStorage.getItem(`inventra:selected-inventory:${userId}`) || undefined;
  } catch (error) {
    notice(`Could not restore your saved inventory: ${error.message}`);
    return undefined;
  }
}

function saveInventorySelection() {
  if (!currentUserId || !activeInventoryOwnerId) return;
  try {
    localStorage.setItem(`inventra:selected-inventory:${currentUserId}`, activeInventoryOwnerId);
  } catch (error) {
    notice(`Could not save your inventory selection: ${error.message}`);
  }
}

function activeInventoryContext() {
  return inventoryContexts.find(context => context.owner_id === activeInventoryOwnerId);
}

function canChangeActiveInventory(action) {
  if (!currentUserId) return false;
  if (activeInventoryOwnerId === currentUserId) return true;
  const context = activeInventoryContext();
  return context?.[`can_${action}`] ?? (action !== 'order' && context?.access_level === 'editor');
}

function renderInventorySelector() {
  const select = $('inventoryOwnerSelect');
  $('inventorySelector').hidden = inventoryContexts.length < 2;
  select.innerHTML = inventoryContexts.map(context => {
    const label = context.owner_id === currentUserId
      ? 'My inventory'
        : `${context.display_name}'s inventory · ${context.owner_email || context.owner_id.slice(0, 8)}`;
    return `<option value="${safe(context.owner_id)}">${safe(label)}</option>`;
  }).join('');
  if (activeInventoryOwnerId) select.value = activeInventoryOwnerId;
  fitInventorySelect();
}

function connectionStatus(state) {
  const indicator = $('connectionStatus');
  indicator.dataset.state = state;
  indicator.textContent = state === 'connected' ? 'Connected' : state === 'error' ? 'Disconnected' : 'Connecting';
  indicator.title = state === 'connected' ? 'Database connected' : state === 'error' ? 'Database unavailable' : 'Connecting to database';
  indicator.setAttribute('aria-label', indicator.title);
}

function renderItem(item) {
  const canEdit = canChangeActiveInventory('edit');
  const canOpenItem = Boolean(currentUserId);
  const status = stockStatus(item);
  const orderedQuantity = order(item);
  const future = futureDisplay(item);
  const statusClass = order(item)
    ? item.current
      ? 'low'
      : 'empty'
    : '';
  return `
    <tr role="row"
      data-i="${item.index}"
      ${canOpenItem ? `tabindex="0" aria-label="${canEdit ? 'Edit' : 'Open'} ${safe(item.name)}"` : ''}
      ${busy || demoMode || !canOpenItem ? 'aria-disabled="true"' : ''}
    >
      <td role="cell">
        <div class="item-cell-content">
          <span class="item-copy">${safe(item.name)}</span>
          ${lowStockOnly ? `<span class="item-group" title="${safe(item.group.trim() || 'Ungrouped')}">${safe(item.group.trim() || 'Ungrouped')}</span>` : ''}
          ${status ? `<span class="pill ${statusClass}" role="img" aria-label="${safe(status)}">
            ${status}
          </span>` : ''}
        </div>
      </td>
      <td role="cell" class="num-col">
        <span class="mobile-quantity-label" aria-hidden="true">On hand</span>
        ${item.current == null ? '<span aria-label="Quantity not tracked">—</span>' : `<div class="qty">
          <input
            aria-label="On hand for ${safe(item.name)}${item.unit ? ` in ${safe(item.unit)}` : ''}"
            type="number"
            min="0"
            step="1"
            data-i="${item.index}"
            data-field="current"
            value="${item.current}"
            ${busy || demoMode || !canEdit ? 'disabled' : ''}
          >
          ${item.unit ? `<span class="quantity-unit" title="${safe(item.unit)}">${safe(item.unit)}</span>` : ''}
        </div>`}
      </td>
      <td role="cell" class="num-col" ${showFutureOnHand ? '' : 'hidden'}><span class="order-value">${future.value}${future.unit ? `<span class="quantity-unit" title="${safe(future.unit)}">${safe(future.unit)}</span>` : ''}</span></td>
      <td role="cell" class="num-col">
        <span class="mobile-quantity-label" aria-hidden="true">To order</span>
        <span class="order-value">${orderedQuantity == null ? '—' : formatOrderQuantity(orderedQuantity)}${orderedQuantity != null && (item.order_unit || item.unit) ? `<span class="quantity-unit" title="${safe(item.order_unit || item.unit)}">${safe(item.order_unit || item.unit)}</span>` : ''}</span>
      </td>
    </tr>
  `;
}

function render() {
  updateOverdueOrders();
  renderFutureTimeline();
  const scrollContainer = $('rows').closest('.scroll');
  const scrollPosition = {
    x: window.scrollX,
    y: window.scrollY,
    left: scrollContainer ? scrollContainer.scrollLeft : 0,
    top: scrollContainer ? scrollContainer.scrollTop : 0,
  };

  const query = $('search').value.trim();
  $('futureOnHandHeader').hidden = !showFutureOnHand;
  $('inventoryTable').classList.toggle('future-on-hand-hidden', !showFutureOnHand);
  $('showFutureOnHand').checked = showFutureOnHand;
  const rows = dataQuery === query ? data.map((item, index) => ({ ...item, index })) : [];
  renderInventorySelector();
  const groups = new Map();

  rows.forEach(item => {
    const name = item.group.trim() || 'Ungrouped';
    const key = name.toLocaleLowerCase();
    const group = groups.get(key) || { key, name, items: [] };
    group.items.push(item);
    groups.set(key, group);
  });

  let sortedGroups = [...groups.values()].sort((a, b) => {
    const aUngrouped = a.name.toLocaleLowerCase() === 'ungrouped';
    const bUngrouped = b.name.toLocaleLowerCase() === 'ungrouped';

    if (aUngrouped !== bUngrouped) {
      return aUngrouped ? 1 : -1;
    }

    return a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
      numeric: true,
    });
  });

  // Keep the group control in place while a search is pending or has no matches.
  if (sortedGroups.length) {
    lastGroups = sortedGroups.map(({ key, name }) => ({ key, name }));
  } else if (query || searchLoading) {
    sortedGroups = lastGroups.map(group => ({ ...group, items: [] }));
  } else {
    lastGroups = [];
  }

  if (selectedGroupKey === undefined && sortedGroups.length) {
    selectedGroupKey = sortedGroups[0].key;
  } else if (
    selectedGroupKey !== undefined &&
    sortedGroups.length &&
    !sortedGroups.some(group => group.key === selectedGroupKey)
  ) {
    selectedGroupKey = sortedGroups[0].key;
  }

  const selectedGroup = sortedGroups.find(
    group => group.key === selectedGroupKey
  );
  if (selectedGroup) {
    selectedGroup.items.sort((a, b) => {
    if (!sortColumn) {
      return a.index - b.index;
    }

    return (
      (query ? b.relevance - a.relevance : 0) ||
      sortComparators[sortColumn](a, b) * sortDirection ||
      a.index - b.index
    );
    });
  }

  $('groupSelect').innerHTML = sortedGroups.length ?
    sortedGroups
    .map(
      group =>
        `<option value="${safe(group.key)}">${safe(group.name)}</option>`
    )
    .join('') : '<option value="">Groups</option>';
  $('groupSelect').disabled = sortedGroups.length === 0;
  $('groupSelector').hidden = sortedGroups.length === 0 && !query && !searchLoading;
  $('inventoryTable').hidden = false;
  const visibleItems = lowStockOnly
    ? rows.filter(item => ['Low', 'Out'].includes(stockStatus(item))).sort((a, b) =>
      (query ? b.relevance - a.relevance : 0) || sortComparators[sortColumn](a, b) * sortDirection || a.index - b.index)
    : selectedGroup?.items || [];
  $('lowStockFilter').setAttribute('aria-pressed', String(lowStockOnly));
  $('groupSelect').disabled = lowStockOnly || sortedGroups.length === 0;
  $('emptyState').hidden = visibleItems.length > 0;
  $('emptyState').textContent = searchLoading ? 'Searching…' : query
    ? lowStockOnly ? 'No low or out-of-stock items match your search.' : 'No items match your search. Try a different term.'
    : lowStockOnly ? 'No low or out-of-stock items.'
    : activeInventoryOwnerId !== currentUserId
      ? 'This shared inventory is empty.'
      : 'Your inventory is empty. Add an item to get started.';
  if (selectedGroup) {
    $('groupSelect').value = selectedGroup.key;
  }
  fitGroupSelect();

  $('rows').innerHTML = visibleItems.map(renderItem).join('');

  const groupOptions = [
    ...new Set(
      data
        .map(item => item.group.trim())
        .filter(Boolean)
    ),
  ].sort((a, b) =>
    a.localeCompare(b, undefined, {
      sensitivity: 'base',
      numeric: true,
    })
  );
  $('groupOptions').innerHTML = groupOptions
    .map(group => `<option value="${safe(group)}"></option>`)
    .join('');

  $('rows')
    .closest('table')
    .querySelectorAll('thead th')
    .forEach(header => {
      const sortButtons = [
        ...header.querySelectorAll('button[data-sort]'),
      ];
      const sortedButton = sortButtons.find(
        button => button.dataset.sort === sortColumn
      );
      header.setAttribute(
        'aria-sort',
        sortedButton
          ? sortDirection === 1
            ? 'ascending'
            : 'descending'
          : 'none'
      );
      sortButtons.forEach(button => {
        button.querySelector('.sort-indicator').textContent =
          button === sortedButton
            ? sortDirection === 1
              ? '▲'
              : '▼'
            : '';
      });
    });

  $('add').disabled = busy || demoMode || !canChangeActiveInventory('add');

  if (scrollContainer) {
    scrollContainer.scrollLeft = scrollPosition.left;
    scrollContainer.scrollTop = scrollPosition.top;
  }

  window.scrollTo(scrollPosition.x, scrollPosition.y);
}

function requestRefresh({ quiet = false } = {}) {
  if (!currentUserId) return;
  if (busy) {
    if (!quiet) refreshPending = true;
    return;
  }
  void sync({ quiet });
}

function flushRefresh() {
  if (refreshPending && !busy) {
    refreshPending = false;
    requestRefresh();
  }
}

async function sync({ quiet = false } = {}) {
  if (!currentUserId || !client) return false;
  const epoch = sessionEpoch;
  const query = $('search').value.trim();
  const previousState = quiet
    ? JSON.stringify({ inventoryContexts, activeInventoryOwnerId, data, dataQuery, demoMode, purchaseOrders, purchaseOrdersError })
    : null;
  busy = true;
  if (!quiet) {
    searchLoading = true;
    render();
  }
  let connected = false;
  let requestedOwnerId = activeInventoryOwnerId;
  try {
    const { data: contexts, error: contextError } = await client.rpc('list_accessible_inventories');
    if (contextError) throw contextError;
    if (epoch !== sessionEpoch || query !== $('search').value.trim()) return false;
    inventoryContexts = contexts || [];
    const savedOwnerId = restoreInventorySelection(currentUserId);
    const selectedContext =
      inventoryContexts.find(context => context.owner_id === savedOwnerId) ||
      inventoryContexts.find(context => context.owner_id === currentUserId) ||
      inventoryContexts[0];
    const nextOwnerId = selectedContext?.owner_id || currentUserId;
    if (nextOwnerId !== activeInventoryOwnerId) {
      if ($('modal').open) {
        clearTimeout(autosaveTimer);
        editingId = null;
        editingName = null;
        $('modal').close();
      }
      activeInventoryOwnerId = nextOwnerId;
      futureCutoff = null;
      purchaseOrders = [];
      purchaseOrdersError = '';
      selectedGroupKey = restoreGroupSelection(currentUserId, activeInventoryOwnerId);
      data = [];
      dataQuery = '';
      lastGroups = [];
      saveInventorySelection();
    }
    if ($('modal').open && editingId != null) {
      updateItemPermissions();
    }
    if (!quiet) render();
    requestedOwnerId = activeInventoryOwnerId;
    const items = [];
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      const { data: page, error } = await client.rpc('search_inventory_for_owner', {
        p_owner_id: requestedOwnerId,
        search_text: query,
        page_limit: pageSize,
        page_offset: offset,
      });
      if (error) throw error;
      if (epoch !== sessionEpoch || requestedOwnerId !== activeInventoryOwnerId || query !== $('search').value.trim()) return false;
      if (page.length) {
        const { data: units, error: unitError } = await client
          .from('inventory')
          .select('id, unit, order_unit, conversion_factor')
          .eq('owner_id', requestedOwnerId)
          .in('id', page.map(item => item.id));
        if (unitError) throw unitError;
        if (epoch !== sessionEpoch || requestedOwnerId !== activeInventoryOwnerId || query !== $('search').value.trim()) return false;
        if (!units || units.length !== page.length) throw new Error('Could not load units for all inventory items.');
        const unitsById = new Map(units.map(item => [String(item.id), item]));
        items.push(...page.map(item => ({ ...item, ...unitsById.get(String(item.id)) })));
      }
      if (page.length < pageSize) break;
    }
    const orders = [];
    let ordersError = '';
    for (let offset = 0; ; offset += pageSize) {
      const result = await client.from('purchase_orders').select('id, item_id, item_name, quantity, order_unit, on_hand_quantity, status, created_at, expected_date, created_by, created_by_name').eq('owner_id', requestedOwnerId).eq('status', 'open').order('id').range(offset, offset + pageSize - 1);
      if (epoch !== sessionEpoch || requestedOwnerId !== activeInventoryOwnerId || query !== $('search').value.trim()) return false;
      if (result.error) { ordersError = result.error.message; break; }
      orders.push(...result.data);
      if (result.data.length < pageSize) break;
    }
    purchaseOrders = orders;
    purchaseOrdersError = ordersError;
    data = normalizeItems(items);
    dataQuery = query;
    demoMode = false;
    connectionStatus('connected');
    const allowedActions = ['add', 'edit', 'delete', 'order'].filter(canChangeActiveInventory);
    notice(activeInventoryOwnerId === currentUserId
      ? ''
      : allowedActions.length
        ? `You can ${new Intl.ListFormat('en').format(allowedActions)} items in this shared inventory.`
        : 'You have view-only access to this shared inventory.',
    'info');
    connected = true;
  } catch (error) {
    if (epoch !== sessionEpoch || requestedOwnerId !== activeInventoryOwnerId || query !== $('search').value.trim()) return false;
    connectionStatus('error');
    notice(`Could not load inventory: ${error.message}`);
  } finally {
    if (epoch === sessionEpoch) {
      busy = false;
      searchLoading = query !== $('search').value.trim();
      const currentState = quiet
        ? JSON.stringify({ inventoryContexts, activeInventoryOwnerId, data, dataQuery, demoMode, purchaseOrders, purchaseOrdersError })
        : null;
      if (!quiet || currentState !== previousState) render();
      flushRefresh();
    }
  }
  return connected;
}

async function mutate(action) {
  if (busy || !currentUserId || !client) return false;
  const permission = action.type === 'set' ? 'edit' : action.type;
  if (!canChangeActiveInventory(permission)) {
    const message = `You don’t have permission to ${permission} items in this inventory.`;
    notice(message);
    if (action.type === 'add') $('modalError').textContent = message;
    return false;
  }
  const epoch = sessionEpoch;
  const item = data.find(entry => action.id != null ? String(entry.id) === String(action.id) : entry.name === (action.oldName || action.name));
  const method = action.type === 'add' ? 'POST' : action.type === 'delete' ? 'DELETE' : 'PUT';
  if (method !== 'POST' && !item) { notice('Item not found. Refresh and try again.'); return false; }
  const payload = action.type === 'set' ? { ...item, [action.field]: action.value } : action;
  busy = true;
  render();
  try {
    const body = {
      name: payload.name,
      group: payload.group || '',
      unit: payload.unit || '',
      order_unit: payload.order_unit || '',
      conversion_factor: payload.conversion_factor,
      current: payload.current,
      goal: payload.goal,
      ...(action.type === 'add' ? { owner_id: activeInventoryOwnerId } : {}),
    };
    const query = client.from('inventory');
    const operation = method === 'POST' ? query.insert(body) : method === 'DELETE' ? query.delete().eq('id', item.id) : query.update(body).eq('id', item.id);
    const { data: result, error } = await operation.select();
    if (error) throw error;
    if (epoch !== sessionEpoch) return false;
    if (!result.length) throw new Error('The item is unavailable or your permissions have changed.');
    busy = false;
    const refreshed = await sync();
    if (!refreshed) notice('Saved, but could not refresh inventory.', 'warning');
    return true;
  } catch (error) {
    if (epoch !== sessionEpoch) return false;
    let message = `Could not save: ${error.message}`;
    if (action.type === 'add' && error.code === '42501') {
      try {
        const { data: hasActiveSession, error: sessionError } = await client.rpc('has_inventory_session');
        message += sessionError
          ? ` Session check failed: ${sessionError.message}`
          : hasActiveSession
            ? ' Supabase confirms an active session.'
            : ' Supabase reports no active session for this login.';
      } catch (sessionError) {
        message += ` Session check failed: ${sessionError.message}`;
      }
    }
    notice(message);
    if (action.type === 'add') $('modalError').textContent = message;
    busy = false;
    render();
    flushRefresh();
    return false;
  }
}

function openItem(index) {
  if (busy || demoMode || !currentUserId) {
    return;
  }

  const item = data[index];
  editingName = item.name;
  editingId = item.id;
  lastSavedEdit = JSON.stringify({
    name: item.name,
    group: item.group || '',
    unit: item.unit || '',
    order_unit: item.order_unit || '',
    conversion_factor: item.conversion_factor,
    current: item.current,
    goal: item.goal,
  });
  $('itemName').value = item.name;
  $('itemUnit').value = item.unit || '';
  $('itemOrderUnit').value = item.order_unit || '';
  $('futureUnitField').hidden = false;
  $('futureUnitSelect').value = futureUnitPreference(item.id);
  updateFutureUnitLabels();
  $('newItem').elements.conversion_factor.value = item.conversion_factor;
  $('trackQuantity').checked = item.current != null;
  $('newItem').elements.current.value = item.current ?? 0;
  $('newItem').elements.goal.value = item.goal ?? '';
  updateQuantityFields();
  $('itemGroup').value = item.group || '';
  $('modalError').textContent = '';
  $('saveItem').hidden = true;
  $('saveStatus').textContent = '';
  $('modal').showModal();
  $('modal').querySelector('.dialog-heading').focus();
  document.activeElement.blur();
}

$('rows').onclick = event => {
  if (event.target.closest('button, input, select, a')) {
    return;
  }

  const row = event.target.closest('tr[data-i]');
  if (row) {
    openItem(+row.dataset.i);
  }
};

$('rows').onkeydown = event => {
  if (
    event.target.matches('tr[data-i]') &&
    (event.key === 'Enter' || event.key === ' ')
  ) {
    event.preventDefault();
    openItem(+event.target.dataset.i);
  }
};

$('rows').onchange = event => {
  const input = event.target;

  if (input.dataset.field) {
    const value = +input.value;

    if (input.value === '' || !valid(value)) {
      render();
      return;
    }

    mutate({
      type: 'set',
      name: data[+input.dataset.i].name,
      field: input.dataset.field,
      value,
    });
  }
};

$('search').oninput = () => {
  clearTimeout(searchTimer);
  searchLoading = true;
  render();
  searchTimer = setTimeout(requestRefresh, 250);
};
$('groupSelect').onchange = event => {
  selectedGroupKey = event.target.value;
  saveGroupSelection();
  render();
};
$('lowStockFilter').onclick = () => {
  lowStockOnly = !lowStockOnly;
  render();
};
$('futureCalendarButton').onclick = () => {
  const panel = $('futureCalendarPanel');
  panel.hidden = !panel.hidden;
  $('futureCalendarButton').setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) {
    positionFutureCalendar();
    $('futureCalendarDate').focus();
  }
};
function positionFutureCalendar() {
  const panel = $('futureCalendarPanel');
  const anchor = $('futureTimeline').getBoundingClientRect();
  const width = Math.min(310, window.innerWidth - 24);
  panel.style.left = `${Math.max(12 - anchor.left, Math.min(0, window.innerWidth - 12 - width - anchor.left))}px`;
}
window.addEventListener('resize', () => { if (!$('futureCalendarPanel').hidden) positionFutureCalendar(); });
function closeFutureCalendar() {
  $('futureCalendarPanel').hidden = true;
  $('futureCalendarButton').setAttribute('aria-expanded', 'false');
}
$('futureCalendarDate').addEventListener('change', event => {
  if (!event.target.value) { event.target.value = futureCutoff || ''; return; }
  futureCutoff = event.target.value;
  render();
  closeFutureCalendar();
  $('futureCalendarButton').focus();
});
$('futureAllOrders').onclick = () => { futureCutoff = null; $('futureCalendarDate').value = ''; render(); closeFutureCalendar(); $('futureCalendarButton').focus(); };
document.addEventListener('click', event => { if (!event.target.closest('#futureTimeline')) closeFutureCalendar(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('futureCalendarPanel').hidden) { closeFutureCalendar(); $('futureCalendarButton').focus(); }
});
let purchaseItems = [];
let purchaseDialogRequest = 0;
function renderPurchaseOrders() {
  updateOverdueOrders();
  const editable = canChangeActiveInventory('order');
  $('purchaseOrderForm').hidden = !editable;
  const groups = new Map();
  [...purchaseOrders].sort((a, b) => (a.expected_date || '9999-99-99').localeCompare(b.expected_date || '9999-99-99') || (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0)).forEach(po => {
    const date = po.expected_date ? new Date(`${po.expected_date}T12:00:00`) : null;
    const validDate = date && !Number.isNaN(date.getTime());
    const key = validDate ? po.expected_date : 'unknown';
    if (!groups.has(key)) groups.set(key, { label: validDate ? new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(date) : 'No expected date', orders: [] });
    groups.get(key).orders.push(po);
  });
  $('purchaseOrderList').innerHTML = groups.size ? [...groups.values()].map((group, index) => `<li class="purchase-date-group"><div class="purchase-date-heading"><h4 id="purchase-date-${index}">${safe(group.label)}</h4><span>${group.orders.length} ${group.orders.length === 1 ? 'order' : 'orders'}</span></div><ul aria-labelledby="purchase-date-${index}">${group.orders.map(po => `<li><div><strong>${safe(po.item_name)}</strong><span>${po.quantity} ${safe(po.order_unit || '')}</span>${po.created_by ? `<details class="purchase-creator"><summary>Ordered by ${safe(po.created_by === currentUserId ? 'you' : po.created_by_name || 'unknown')}</summary><div class="purchase-creator-id"><span>Account ID</span><code>${safe(po.created_by)}</code></div></details>` : `<span>Ordered by ${safe(po.created_by_name || 'unknown')}</span>`}</div>${editable ? `<div class="purchase-actions"><button type="button" data-order="${safe(po.id)}" data-action="received" aria-label="Receive ${safe(po.item_name)}">Receive</button><button type="button" data-order="${safe(po.id)}" data-action="cancelled" aria-label="Cancel ${safe(po.item_name)} order" title="Cancel order"><span aria-hidden="true">×</span></button></div>` : ''}</li>`).join('')}</ul></li>`).join('') : '<li class="purchase-empty">No open orders.</li>';
  $('purchaseOrderCount').textContent = purchaseOrdersError ? '' : `${purchaseOrders.length} ${purchaseOrders.length === 1 ? 'order' : 'orders'}`;
  $('purchaseMessage').textContent = purchaseOrdersError ? `Could not load purchase orders: ${purchaseOrdersError}` : editable ? '' : 'You have view-only access to purchase orders.';
}
function updatePurchaseHint() {
  const item = purchaseItems.find(entry => String(entry.id) === $('purchaseItem').value);
  const orderUnit = item?.order_unit?.trim() || item?.unit?.trim() || '';
  const onHandUnit = item?.unit?.trim() || '';
  $('purchaseQuantityLabel').textContent = orderUnit ? `Quantity (${orderUnit})` : 'Quantity';
  $('purchaseUnitHint').textContent = !item ? ($('purchaseItemSearch').value.trim() ? 'No matching tracked items.' : 'No tracked items available.')
    : Number(item.conversion_factor) !== 1 || (item.order_unit?.trim() && item.order_unit.trim() !== onHandUnit)
      ? `1 ${orderUnit || 'order unit'} = ${item.conversion_factor} ${onHandUnit || 'on-hand units'}`
      : '';
  $('purchaseOrderForm').querySelector('button[type="submit"]').disabled = !item;
}
function filterPurchaseItems() {
  const query = $('purchaseItemSearch').value.trim().toLocaleLowerCase();
  const selected = $('purchaseItem').value;
  const matches = purchaseItems.filter(item => item.name.toLocaleLowerCase().includes(query) || (item.group || '').toLocaleLowerCase().includes(query));
  $('purchaseItem').innerHTML = matches.length ? matches.map(item => `<option value="${safe(item.id)}">${safe(item.name)}</option>`).join('') : '<option value="">No matching items</option>';
  if (matches.some(item => String(item.id) === selected)) $('purchaseItem').value = selected;
  updatePurchaseHint();
}
async function openPurchaseOrders(selectedItemId = null) {
  const request = ++purchaseDialogRequest;
  const owner = activeInventoryOwnerId;
  $('ordersDialog').showModal();
  if (!$('purchaseDate').value) {
    $('purchaseDate').value = localDateKey();
  }
  renderPurchaseOrders();
  if (!canChangeActiveInventory('order')) return;
  purchaseItems = [];
  $('purchaseItemSearch').value = '';
  $('purchaseItemSearch').disabled = true;
  $('purchaseItem').innerHTML = '<option value="">Loading…</option>';
  $('purchaseOrderForm').querySelector('button[type="submit"]').disabled = true;
  const items = [];
  for (let offset = 0; ; offset += 100) {
    const { data: page, error } = await client.from('inventory').select('id, name, group, unit, order_unit, conversion_factor, current').eq('owner_id', owner).not('current', 'is', null).order('name').order('id').range(offset, offset + 99);
    if (request !== purchaseDialogRequest || owner !== activeInventoryOwnerId || !$('ordersDialog').open) return;
    if (error) { $('purchaseMessage').textContent = `Could not load items: ${error.message}`; return; }
    items.push(...page);
    if (page.length < 100) break;
  }
  purchaseItems = items;
  $('purchaseItemSearch').disabled = false;
  filterPurchaseItems();
  if (selectedItemId != null) {
    if (items.some(item => String(item.id) === String(selectedItemId))) {
      $('purchaseItem').value = String(selectedItemId);
      updatePurchaseHint();
    } else {
      $('purchaseItem').value = '';
      $('purchaseOrderForm').querySelector('button[type="submit"]').disabled = true;
      $('purchaseMessage').textContent = 'This item is unavailable or quantity tracking is off. Choose another item to order.';
    }
  }
}
$('purchaseOrdersButton').onclick = () => void openPurchaseOrders();
$('closeOrders').onclick = () => $('ordersDialog').close();
$('ordersDialog').addEventListener('click', event => {
  if (event.target !== event.currentTarget) return;
  const bounds = event.currentTarget.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
    event.currentTarget.close();
  }
});
$('showFutureOnHand').onchange = event => {
  showFutureOnHand = event.target.checked;
  try { localStorage.setItem(`inventra:future-on-hand:${currentUserId}`, String(showFutureOnHand)); }
  catch { $('purchaseMessage').textContent = 'Could not save this display preference on this device.'; }
  render();
};
$('ordersDialog').addEventListener('close', () => { purchaseDialogRequest++; });
$('purchaseItem').onchange = updatePurchaseHint;
$('purchaseItemSearch').oninput = filterPurchaseItems;
$('purchaseItemSearch').onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
$('purchaseOrderForm').onsubmit = async event => {
  event.preventDefault();
  if (!canChangeActiveInventory('order') || !event.currentTarget.reportValidity()) return;
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  $('purchaseMessage').textContent = 'Saving…';
  const epoch = sessionEpoch;
  const { error } = await client.rpc('schedule_purchase_order', { p_item_id: $('purchaseItem').value, p_quantity: Number($('purchaseQuantity').value), p_expected_date: $('purchaseDate').value });
  if (epoch !== sessionEpoch || !$('ordersDialog').open) return;
  if (error) { $('purchaseMessage').textContent = error.message; button.disabled = false; return; }
  await sync();
  if (epoch === sessionEpoch && $('ordersDialog').open) { renderPurchaseOrders(); updatePurchaseHint(); }
};
$('purchaseOrderList').onclick = async event => {
  const button = event.target.closest('button[data-order]');
  if (!button || !canChangeActiveInventory('order')) return;
  const epoch = sessionEpoch;
  if (button.dataset.action === 'cancelled') {
    const orderToCancel = purchaseOrders.find(order => String(order.id) === button.dataset.order);
    if (!orderToCancel) return;
    const quantity = `${orderToCancel.quantity}${orderToCancel.order_unit ? ` ${orderToCancel.order_unit}` : ''}`;
    if (!window.confirm(`Cancel the order for ${quantity} of ${orderToCancel.item_name}?`)) return;
    if (epoch !== sessionEpoch || !$('ordersDialog').open || !canChangeActiveInventory('order')) return;
  }
  const buttons = [...$('purchaseOrderList').querySelectorAll('button')];
  buttons.forEach(control => { control.disabled = true; });
  const { error } = await client.rpc('close_purchase_order', { p_order_id: button.dataset.order, p_action: button.dataset.action });
  if (epoch !== sessionEpoch || !$('ordersDialog').open) return;
  if (error) { $('purchaseMessage').textContent = error.message; buttons.forEach(control => { control.disabled = false; }); return; }
  await sync();
  if (epoch === sessionEpoch && $('ordersDialog').open) renderPurchaseOrders();
};
$('inventoryOwnerSelect').onchange = event => {
  if ($('modal').open) {
    event.target.value = activeInventoryOwnerId;
    notice('Close the item editor before switching inventories.', 'warning');
    return;
  }
  const nextOwnerId = event.target.value;
  if (nextOwnerId === activeInventoryOwnerId) return;
  if (!inventoryContexts.some(context => context.owner_id === nextOwnerId)) return;
  activeInventoryOwnerId = nextOwnerId;
  futureCutoff = null;
  purchaseOrders = [];
  purchaseOrdersError = '';
  saveInventorySelection();
  selectedGroupKey = restoreGroupSelection(currentUserId, activeInventoryOwnerId);
  data = [];
  dataQuery = '';
  lastGroups = [];
  searchLoading = true;
  render();
  requestRefresh();
};
window.addEventListener('resize', () => {
  fitGroupSelect();
  fitInventorySelect();
});
$('rows')
  .closest('table')
  .querySelector('thead').onclick = event => {
  const button = event.target.closest('button[data-sort]');

  if (!button) {
    return;
  }

  if (sortColumn === button.dataset.sort) {
    sortDirection *= -1;
  } else {
    sortColumn = button.dataset.sort;
    sortDirection = 1;
  }

  render();
};
$('add').onclick = () => {
  if (busy || demoMode || !canChangeActiveInventory('add')) return;
  editingName = null;
  editingId = null;
  $('futureUnitField').hidden = true;
  $('newItem').reset();
  updateQuantityFields();
  $('modalTitle').textContent = 'Add item';
  $('modalError').textContent = '';
  $('saveItem').textContent = 'Add item';
  $('saveItem').hidden = false;
  $('saveStatus').textContent = '';
  $('deleteItem').hidden = true;
  $('modal').showModal();
  $('itemName').focus();
};
function updateQuantityFields() {
  const form = $('newItem');
  const enabled = $('trackQuantity').checked;
  updateItemPermissions();
  $('quantityFields').hidden = !enabled;
  form.elements.current.disabled = !enabled;
  form.elements.current.required = enabled;
  form.elements.goal.disabled = !enabled;
  if (enabled && form.elements.current.value === '') form.elements.current.value = '0';
}

function updateItemPermissions() {
  const form = $('newItem');
  const readOnly = editingId != null && !canChangeActiveInventory('edit');
  form.elements.name.readOnly = readOnly;
  form.elements.group.readOnly = readOnly;
  form.elements.unit.readOnly = readOnly;
  form.elements.order_unit.readOnly = readOnly;
  form.elements.conversion_factor.readOnly = readOnly;
  $('trackQuantity').disabled = readOnly;
  form.elements.current.readOnly = readOnly;
  form.elements.goal.readOnly = readOnly;
  if (editingId != null) {
    $('modalTitle').textContent = readOnly ? 'Item details' : 'Edit item';
    $('deleteItem').hidden = !canChangeActiveInventory('delete');
  }
  $('orderItem').hidden = editingId == null || !canChangeActiveInventory('order');
}

function updateFutureUnitLabels() {
  const onHand = $('itemUnit').value.trim();
  const orderUnit = $('itemOrderUnit').value.trim() || onHand;
  $('futureUnitSelect').options[0].textContent = onHand ? `On hand (${onHand})` : 'On hand units';
  $('futureUnitSelect').options[1].textContent = orderUnit ? `To order (${orderUnit})` : 'To order units';
}
$('itemUnit').addEventListener('input', updateFutureUnitLabels);
$('itemOrderUnit').addEventListener('input', updateFutureUnitLabels);
$('futureUnitSelect').addEventListener('change', event => {
  event.stopPropagation();
  if (editingId == null) return;
  try {
    localStorage.setItem(futureUnitKey(editingId), event.target.value);
    render();
  } catch {
    event.target.value = futureUnitPreference(editingId);
    $('modalError').textContent = 'Could not save the display preference on this device.';
  }
});

function editValues() {
  const form = $('newItem');
  const name = form.elements.name.value.trim();
  const unit = form.elements.unit.value.trim();
  const orderUnit = form.elements.order_unit.value.trim();
  const conversionText = form.elements.conversion_factor.value;
  const conversionFactor = Number(conversionText);
  const currentText = form.elements.current.value;
  const goalText = form.elements.goal.value;
  const tracking = $('trackQuantity').checked;
  const current = tracking ? Number(currentText) : null;
  const goal = tracking && goalText !== '' ? Number(goalText) : null;
  if (!name || (tracking && (currentText === '' || !valid(current))) || (goal != null && !valid(goal))) {
    $('modalError').textContent = 'Enter a name and valid non-negative whole quantities.';
    return null;
  }
  if (unit.length > 20) {
    $('modalError').textContent = 'Unit must be 20 characters or fewer.';
    return null;
  }
  if (orderUnit.length > 20) {
    $('modalError').textContent = 'To order unit must be 20 characters or fewer.';
    return null;
  }
  if (conversionText === '' || !validConversionFactor(conversionFactor)) {
    $('modalError').textContent = 'Enter a valid conversion factor greater than zero.';
    form.elements.conversion_factor.focus();
    return null;
  }
  if (!orderUnit && conversionFactor !== 1) {
    $('modalError').textContent = 'Enter a To order unit when using a conversion factor other than 1.';
    form.elements.order_unit.focus();
    return null;
  }
  if (data.some(item => String(item.id) !== String(editingId) && item.name.toLowerCase() === name.toLowerCase())) {
    $('modalError').textContent = 'An item with that name already exists.';
    return null;
  }
  $('modalError').textContent = '';
  return {
    name,
    group: form.elements.group.value.trim(),
    unit,
    order_unit: orderUnit,
    conversion_factor: conversionFactor,
    current,
    goal,
  };
}

async function saveEdit() {
  clearTimeout(autosaveTimer);
  while (autosavePromise) {
    if (!await autosavePromise) return false;
  }
  if (editingId == null || !canChangeActiveInventory('edit')) return false;
  const values = editValues();
  if (!values) { $('saveStatus').textContent = 'Changes not saved'; return false; }
  const snapshot = JSON.stringify(values);
  if (snapshot === lastSavedEdit) return true;
  const id = editingId;
  const epoch = sessionEpoch;
  $('saveStatus').textContent = 'Saving…';
  autosavePromise = (async () => {
    try {
      const { data: rows, error } = await client.from('inventory').update(values).eq('id', id).select();
      if (error) throw error;
      if (!rows.length) throw new Error('The item is unavailable or your permissions have changed.');
      if (epoch !== sessionEpoch || editingId !== id) return false;
      lastSavedEdit = snapshot;
      editingName = values.name;
      $('saveStatus').textContent = 'Saved';
      requestRefresh();
      return true;
    } catch (error) {
      if (epoch === sessionEpoch && editingId === id) {
        $('modalError').textContent = `Could not save: ${error.message}`;
        $('saveStatus').textContent = 'Changes not saved';
      }
      return false;
    }
  })();
  const result = await autosavePromise;
  autosavePromise = null;
  return result;
}

function scheduleEditSave() {
  if (editingId == null || !canChangeActiveInventory('edit')) return;
  clearTimeout(autosaveTimer);
  $('modalError').textContent = '';
  $('saveStatus').textContent = 'Unsaved changes';
  autosaveTimer = setTimeout(() => void saveEdit(), 800);
}

$('trackQuantity').addEventListener('change', updateQuantityFields);
$('newItem').addEventListener('input', scheduleEditSave);
$('newItem').addEventListener('change', () => { if (editingId != null) void saveEdit(); });

async function closeEditor() {
  while (editingId != null && canChangeActiveInventory('edit')) {
    if (!await saveEdit()) return;
    const values = editValues();
    if (!values) return;
    if (JSON.stringify(values) === lastSavedEdit) break;
  }
  clearTimeout(autosaveTimer);
  editingName = null;
  editingId = null;
  $('modalError').textContent = '';
  $('modal').close();
}
$('closeItem').onclick = () => void closeEditor();
$('orderItem').onclick = async () => {
  if (editingId == null || !canChangeActiveInventory('order')) return;
  const itemId = editingId;
  const epoch = sessionEpoch;
  const owner = activeInventoryOwnerId;
  await closeEditor();
  if ($('modal').open || epoch !== sessionEpoch || owner !== activeInventoryOwnerId || !canChangeActiveInventory('order')) return;
  void openPurchaseOrders(itemId);
};
$('modal').addEventListener('cancel', event => { event.preventDefault(); void closeEditor(); });
$('modal').addEventListener('click', event => {
  if (event.target !== $('modal')) return;
  const rect = $('modal').getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
    void closeEditor();
  }
});
$('deleteItem').onclick = async () => {
  if (editingId == null || !canChangeActiveInventory('delete')) return;
  if (window.confirm(`Delete "${editingName}" from inventory?`)) {
    const id = editingId;
    const epoch = sessionEpoch;
    clearTimeout(autosaveTimer);
    if (autosavePromise) await autosavePromise;
    if (epoch !== sessionEpoch || editingId !== id || !canChangeActiveInventory('delete')) return;
    $('deleteItem').disabled = true;
    try {
      const { data: rows, error } = await client.from('inventory').delete().eq('id', id).select();
      if (error) throw error;
      if (!rows.length) throw new Error('The item is unavailable or your permissions have changed.');
      if (epoch !== sessionEpoch || editingId !== id) return;
      editingName = null;
      editingId = null;
      $('modal').close();
      requestRefresh();
    } catch (error) {
      if (epoch === sessionEpoch) $('modalError').textContent = `Could not delete: ${error.message}`;
    } finally {
      $('deleteItem').disabled = false;
    }
  }
};

$('newItem').onsubmit = async event => {
  event.preventDefault();
  if (editingId != null) { await saveEdit(); return; }

  const formData = new FormData(event.target);
  const name = formData.get('name').trim();
  const tracking = $('trackQuantity').checked;
  const currentText = formData.get('current');
  const goalText = formData.get('goal');
  const current = tracking && currentText !== null && currentText !== '' ? Number(currentText) : null;
  const goal = tracking && goalText !== null && goalText !== '' ? Number(goalText) : null;
  const group = formData.get('group').trim();
  const unit = formData.get('unit').trim();
  const orderUnit = formData.get('order_unit').trim();
  const conversionText = formData.get('conversion_factor');
  const conversionFactor = conversionText == null ? NaN : Number(conversionText);

  if (!name || (tracking && (current == null || !valid(current))) || (goal != null && !valid(goal))) {
    return;
  }
  if (unit.length > 20) {
    $('modalError').textContent = 'Unit must be 20 characters or fewer.';
    $('itemUnit').focus();
    return;
  }
  if (orderUnit.length > 20) {
    $('modalError').textContent = 'To order unit must be 20 characters or fewer.';
    $('itemOrderUnit').focus();
    return;
  }
  if (conversionText == null || conversionText === '' || !validConversionFactor(conversionFactor)) {
    $('modalError').textContent = 'Enter a valid conversion factor greater than zero.';
    $('newItem').elements.conversion_factor.focus();
    return;
  }
  if (!orderUnit && conversionFactor !== 1) {
    $('modalError').textContent = 'Enter a To order unit when using a conversion factor other than 1.';
    $('itemOrderUnit').focus();
    return;
  }

  const duplicate = data.some(
    item =>
      item.name.toLowerCase() === name.toLowerCase() &&
      item.name.toLowerCase() !== editingName?.toLowerCase()
  );

  if (duplicate) {
    $('modalError').textContent =
      'An item with that name already exists.';
    $('itemName').focus();
    return;
  }

  const saved = await mutate(
    editingName
      ? {
          type: 'edit',
          oldName: editingName,
          name,
          current,
          goal,
          group,
          unit,
          order_unit: orderUnit,
          conversion_factor: conversionFactor,
        }
      : { type: 'add', name, current, goal, group, unit, order_unit: orderUnit, conversion_factor: conversionFactor }
  );

  if (!saved) return;

  $('modal').close();
  event.target.reset();
  $('modalError').textContent = '';
  editingName = null;
  $('deleteItem').hidden = true;
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') requestRefresh();
});

let summaryRequest = 0;
document.addEventListener('inventra:open-summary', async () => {
  if (!client || !currentUserId || !activeInventoryOwnerId) return;
  const request = ++summaryRequest;
  const ownerId = activeInventoryOwnerId;
  const epoch = sessionEpoch;
  const context = activeInventoryContext();
  $('summaryOwner').textContent = ownerId === currentUserId
    ? 'My inventory'
    : context?.display_name ? `${context.display_name}’s inventory` : 'Shared inventory';
  $('summaryContent').textContent = 'Loading inventory…';
  try {
    const items = [];
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      const { data: page, error } = await client.from('inventory')
        .select('id, group, current, goal, conversion_factor')
        .eq('owner_id', ownerId).order('id').range(offset, offset + pageSize - 1);
      if (error) throw error;
      if (request !== summaryRequest || epoch !== sessionEpoch || ownerId !== activeInventoryOwnerId || $('summaryView').hidden) return;
      items.push(...page);
      if (page.length < pageSize) break;
    }
    const counts = { Good: 0, Low: 0, Out: 0, untracked: 0 };
    const groups = new Map();
    items.forEach(item => {
      const status = stockStatus(item) || 'untracked';
      counts[status]++;
      const name = item.group?.trim() || 'Ungrouped';
      const key = name.toLocaleLowerCase();
      const group = groups.get(key) || { name, total: 0, attention: 0 };
      group.total++;
      if (status === 'Low' || status === 'Out') group.attention++;
      groups.set(key, group);
    });
    const stats = [['Total items', items.length], ['Good', counts.Good], ['Low', counts.Low], ['Out', counts.Out], ['No stock status', counts.untracked], ['Groups', groups.size]];
    const statuses = [['Good', counts.Good, 'good'], ['Low', counts.Low, 'low'], ['Out', counts.Out, 'out'], ['No stock status', counts.untracked, 'unknown']];
    let chartOffset = 0;
    const chartColors = { good: '#6f9978', low: '#d3a253', out: '#a45b5b', unknown: '#c5b9ab' };
    const pieStops = statuses.filter(([, count]) => count > 0).map(([, count, color]) => {
      const start = chartOffset;
      chartOffset += count / items.length * 100;
      return `${chartColors[color]} ${start}% ${chartOffset}%`;
    }).join(', ');
    const sortedGroups = [...groups.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const largestGroup = sortedGroups[0]?.total || 1;
    $('summaryContent').innerHTML = `<div class="summary-grid">${stats.map(([label, count], index) =>
      `<div class="summary-card${index === 0 ? ' summary-card-primary' : ''}"><span>${safe(label)}</span><strong>${count}</strong></div>`).join('')}</div>
      ${items.length ? `<div class="summary-charts">
        <section class="summary-chart" aria-labelledby="stockChartTitle">
          <h3 id="stockChartTitle">Stock status</h3>
          <div class="stock-chart-layout">
            <div class="stock-chart-pie" style="background:conic-gradient(${pieStops})" aria-hidden="true"></div>
            <ul class="stock-chart-legend">${statuses.map(([label, count, color]) => `<li><span><i class="stock-${color}" aria-hidden="true"></i>${label}</span><strong>${count} <small>(${Math.round(count / items.length * 100)}%)</small></strong></li>`).join('')}</ul>
          </div>
        </section>
        <section class="summary-chart" aria-labelledby="groupChartTitle">
          <h3 id="groupChartTitle">Items by group</h3>
          <ul class="group-chart">${sortedGroups.map(group => `<li><div><span>${safe(group.name)}</span><strong>${group.total}</strong></div><div class="group-chart-track" aria-hidden="true"><span style="width:${group.total / largestGroup * 100}%"></span></div>${group.attention ? `<small>${group.attention} low / out</small>` : ''}</li>`).join('')}</ul>
        </section>
      </div>` : '<p class="summary-empty">No items yet.</p>'}`;
  } catch (error) {
    if (request === summaryRequest && epoch === sessionEpoch && !$('summaryView').hidden) $('summaryContent').textContent = `Could not load inventory summary: ${error.message}`;
  }
});

// Refresh other sessions without broadcasting database row identifiers.
setInterval(() => {
  updateOverdueOrders();
  if (currentUserId && document.visibilityState === 'visible' && !$('modal').open && !$('ordersDialog').open && !$('rows').contains(document.activeElement)) {
    requestRefresh({ quiet: true });
  }
}, 15000);

function applySession(session) {
  const nextUserId = session?.user?.id || null;
  if (nextUserId === currentUserId) return;
  // Show a usable screen before initializing optional account details.
  const authView = $('authView');
  const inventoryView = $('inventoryView');
  if (authView) authView.hidden = Boolean(nextUserId);
  if (inventoryView) inventoryView.hidden = !nextUserId;
  if ($('inventoryTools')) $('inventoryTools').hidden = !nextUserId;
  if ($('accountSettingsButton')) $('accountSettingsButton').hidden = !nextUserId;
  sessionEpoch++;
  summaryRequest++;
  if ($('profileMenu')) $('profileMenu').hidden = true;
  $('accountSettingsButton').setAttribute('aria-expanded', 'false');
  activeInventoryOwnerId = nextUserId;
  inventoryContexts = [];
  refreshPending = false;
  clearTimeout(searchTimer);
  searchLoading = false;
  busy = false;
  data = [];
  dataQuery = '';
  $('search').value = '';
  selectedGroupKey = nextUserId ? restoreGroupSelection(nextUserId, nextUserId) : undefined;
  lastGroups = [];
  if ($('modal').open) $('modal').close();
  if ($('ordersDialog').open) $('ordersDialog').close();
  clearTimeout(autosaveTimer);
  editingId = null;
  editingName = null;
  currentUserId = nextUserId;
  futureCutoff = null;
  try { showFutureOnHand = nextUserId ? localStorage.getItem(`inventra:future-on-hand:${nextUserId}`) !== 'false' : true; }
  catch { showFutureOnHand = true; }
  purchaseOrders = [];
  purchaseOrdersError = '';
  let initializationNotice = $('initializationNotice');
  if (!initializationNotice && inventoryView) {
    initializationNotice = document.createElement('div');
    initializationNotice.id = 'initializationNotice';
    initializationNotice.setAttribute('role', 'alert');
    $('inventoryView').prepend(initializationNotice);
  }
  try {
    window.InventraAccount.applySession(session);
    if (initializationNotice) initializationNotice.hidden = true;
  } catch (error) {
    console.error('Account initialization failed:', error);
    if (authView) authView.hidden = Boolean(nextUserId);
    if ($('accountView')) $('accountView').hidden = true;
    if ($('summaryView')) $('summaryView').hidden = true;
    if (inventoryView) inventoryView.hidden = !nextUserId;
    if ($('inventoryTools')) $('inventoryTools').hidden = !nextUserId;
    if ($('accountSettingsButton')) $('accountSettingsButton').hidden = !nextUserId;
    if ($('connectionStatus')) $('connectionStatus').hidden = !nextUserId;
    if (initializationNotice) {
      initializationNotice.textContent = `Account settings could not be initialized: ${error.message}`;
      initializationNotice.hidden = !nextUserId;
    }
    if (nextUserId) void sync();
    return;
  }
  render();
  $('connectionStatus').hidden = !nextUserId;
  if (nextUserId) connectionStatus('pending');
  if (nextUserId) requestRefresh();
}

window.InventraAccount.init({
  client,
  getCurrentUserId: () => currentUserId,
  onSessionChange: applySession,
  onBackToInventory: requestRefresh,
  onRecoveryComplete: () => {
    $('authView').hidden = true;
    $('accountView').hidden = true;
    $('inventoryTools').hidden = false;
    $('inventoryView').hidden = false;
    $('accountSettingsButton').hidden = false;
    notice('Password updated successfully.', 'success');
    requestRefresh();
  },
});

