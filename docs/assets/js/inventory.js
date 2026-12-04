// Use the project URL and publishable (or legacy anon) key, never a secret key.
const supabaseConfig = { url: 'https://lqbhaywypsmgklgxnwxl.supabase.co', key: 'sb_publishable_DKu0Q12YHLtGr_T84z5G-g_kp8tsvKP' };

const groupSelectCanvas = document.createElement('canvas');
const groupSelectContext = groupSelectCanvas.getContext('2d');

const $ = id => document.getElementById(id);

let data = [];
let dataQuery = '';
let searchTimer = null;
let searchLoading = false;
let busy = false;
let demoMode = false;
let refreshPending = false;
const client = window.supabase?.createClient(supabaseConfig.url, supabaseConfig.key);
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

const fitGroupSelect = () => {
  const select = $('groupSelect');
  const option = select.selectedOptions[0];

  if (!option || !groupSelectContext) {
    select.style.width = 'auto';
    return;
  }

  const style = getComputedStyle(select);
  groupSelectContext.font = style.font;
  const horizontalSpace =
    parseFloat(style.paddingLeft) +
    parseFloat(style.paddingRight) +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.borderRightWidth);
  const textWidth = groupSelectContext.measureText(option.textContent).width;
  select.style.width = `${Math.ceil(textWidth + horizontalSpace)}px`;
};

const order = item => item.current == null || item.goal == null ? null : Math.max(0, item.goal - item.current);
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
  items.map(item => ({
    ...item,
    group: typeof item.group === 'string' ? item.group : '',
  }));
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

function notice(message) {
  $('notice').textContent = message;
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
  return context?.[`can_${action}`] ?? (context?.access_level === 'editor');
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
  const canOpenItem = canEdit || canChangeActiveInventory('delete');
  const status = stockStatus(item);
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
          ${status ? `<span class="pill ${statusClass}" role="img" aria-label="${safe(status)}">
            ${status}
          </span>` : ''}
        </div>
      </td>
      <td role="cell" class="num-col">
        <span class="mobile-quantity-label" aria-hidden="true">On hand</span>
        ${item.current == null ? '<span aria-label="Quantity not tracked">—</span>' : `<div class="qty">
          <input
            aria-label="On hand for ${safe(item.name)}"
            type="number"
            min="0"
            step="1"
            data-i="${item.index}"
            data-field="current"
            value="${item.current}"
            ${busy || demoMode || !canEdit ? 'disabled' : ''}
          >
        </div>`}
      </td>
      <td role="cell" class="num-col">
        <span class="mobile-quantity-label" aria-hidden="true">To order</span>
        <span class="order-value">${order(item) ?? '—'}</span>
      </td>
    </tr>
  `;
}

function render() {
  const scrollContainer = $('rows').closest('.scroll');
  const scrollPosition = {
    x: window.scrollX,
    y: window.scrollY,
    left: scrollContainer ? scrollContainer.scrollLeft : 0,
    top: scrollContainer ? scrollContainer.scrollTop : 0,
  };

  const query = $('search').value.trim();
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
  $('emptyState').hidden = rows.length > 0;
  $('emptyState').textContent = searchLoading ? 'Searching…' : query
    ? 'No items match your search. Try a different term.'
    : activeInventoryOwnerId !== currentUserId
      ? 'This shared inventory is empty.'
      : 'Your inventory is empty. Add an item to get started.';
  if (selectedGroup) {
    $('groupSelect').value = selectedGroup.key;
  }
  fitGroupSelect();

  $('rows').innerHTML = selectedGroup
    ? selectedGroup.items.map(renderItem).join('')
    : '';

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

function requestRefresh() {
  if (!currentUserId) return;
  if (busy) {
    refreshPending = true;
    return;
  }
  void sync();
}

function flushRefresh() {
  if (refreshPending && !busy) {
    refreshPending = false;
    requestRefresh();
  }
}

async function sync() {
  if (!currentUserId || !client) return false;
  const epoch = sessionEpoch;
  const query = $('search').value.trim();
  busy = true;
  searchLoading = true;
  render();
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
      selectedGroupKey = restoreGroupSelection(currentUserId, activeInventoryOwnerId);
      data = [];
      dataQuery = '';
      lastGroups = [];
      saveInventorySelection();
    }
    if ($('modal').open && editingId != null) {
      updateItemPermissions();
    }
    render();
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
      items.push(...page);
      if (page.length < pageSize) break;
    }
    data = normalizeItems(items);
    dataQuery = query;
    demoMode = false;
    connectionStatus('connected');
    const allowedActions = ['add', 'edit', 'delete'].filter(canChangeActiveInventory);
    notice(activeInventoryOwnerId === currentUserId
      ? ''
      : allowedActions.length
        ? `You can ${new Intl.ListFormat('en').format(allowedActions)} items in this shared inventory.`
        : 'You have view-only access to this shared inventory.');
    connected = true;
  } catch (error) {
    if (epoch !== sessionEpoch || requestedOwnerId !== activeInventoryOwnerId || query !== $('search').value.trim()) return false;
    connectionStatus('error');
    notice(`Could not load inventory: ${error.message}`);
  } finally {
    if (epoch === sessionEpoch) {
      busy = false;
      searchLoading = query !== $('search').value.trim();
      render();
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
    if (!refreshed) notice('Saved, but could not refresh inventory.');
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
  const canEdit = canChangeActiveInventory('edit');
  const canDelete = canChangeActiveInventory('delete');
  if (busy || demoMode || (!canEdit && !canDelete)) {
    return;
  }

  const item = data[index];
  editingName = item.name;
  editingId = item.id;
  lastSavedEdit = JSON.stringify({ name: item.name, group: item.group || '', current: item.current, goal: item.goal });
  $('itemName').value = item.name;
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
$('inventoryOwnerSelect').onchange = event => {
  if ($('modal').open) {
    event.target.value = activeInventoryOwnerId;
    notice('Close the item editor before switching inventories.');
    return;
  }
  const nextOwnerId = event.target.value;
  if (nextOwnerId === activeInventoryOwnerId) return;
  if (!inventoryContexts.some(context => context.owner_id === nextOwnerId)) return;
  activeInventoryOwnerId = nextOwnerId;
  saveInventorySelection();
  selectedGroupKey = restoreGroupSelection(currentUserId, activeInventoryOwnerId);
  data = [];
  dataQuery = '';
  lastGroups = [];
  searchLoading = true;
  render();
  requestRefresh();
};
window.addEventListener('resize', fitGroupSelect);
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
  $('trackQuantity').disabled = readOnly;
  form.elements.current.readOnly = readOnly;
  form.elements.goal.readOnly = readOnly;
  if (editingId != null) {
    $('modalTitle').textContent = readOnly ? 'Item details' : 'Edit item';
    $('deleteItem').hidden = !canChangeActiveInventory('delete');
  }
}

function editValues() {
  const form = $('newItem');
  const name = form.elements.name.value.trim();
  const currentText = form.elements.current.value;
  const goalText = form.elements.goal.value;
  const tracking = $('trackQuantity').checked;
  const current = tracking ? Number(currentText) : null;
  const goal = tracking && goalText !== '' ? Number(goalText) : null;
  if (!name || (tracking && (currentText === '' || !valid(current))) || (goal != null && !valid(goal))) {
    $('modalError').textContent = 'Enter a name and valid non-negative whole quantities.';
    return null;
  }
  if (data.some(item => String(item.id) !== String(editingId) && item.name.toLowerCase() === name.toLowerCase())) {
    $('modalError').textContent = 'An item with that name already exists.';
    return null;
  }
  $('modalError').textContent = '';
  return { name, group: form.elements.group.value.trim(), current, goal };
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

  if (!name || (tracking && (current == null || !valid(current))) || (goal != null && !valid(goal))) {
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
        }
      : { type: 'add', name, current, goal, group }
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

// Refresh other sessions without broadcasting database row identifiers.
setInterval(() => {
  if (currentUserId && document.visibilityState === 'visible' && !$('modal').open && !$('rows').contains(document.activeElement)) {
    requestRefresh();
  }
}, 15000);

function applySession(session) {
  const nextUserId = session?.user?.id || null;
  if (nextUserId === currentUserId) return;
  sessionEpoch++;
  currentUserId = nextUserId;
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
  clearTimeout(autosaveTimer);
  editingId = null;
  editingName = null;
  render();
  $('inventoryView').hidden = !nextUserId;
  $('inventoryTools').hidden = !nextUserId;
  $('accountSettingsButton').hidden = !nextUserId;
  $('connectionStatus').hidden = !nextUserId;
  if (nextUserId) connectionStatus('pending');
  window.InventraAccount.applySession(session);
  if (nextUserId) {
    requestRefresh();
  }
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
    notice('Password updated successfully.');
    requestRefresh();
  },
});

