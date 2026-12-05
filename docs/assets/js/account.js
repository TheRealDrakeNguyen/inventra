(() => {
  const $ = id => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing interface element: ${id}. Reload the page to update the app.`);
    return element;
  };
  const accountScript = document.currentScript;
  const appBaseUrl = accountScript
    ? new URL('../..', accountScript.src)
    : new URL('./', window.location.href);
  const homeUrl = new URL('./', appBaseUrl);
  const accountUrl = new URL('account/', appBaseUrl);
  const profileAvatarBucket = 'profile-avatars';
  const profileAvatarMaxBytes = 3 * 1024 * 1024;
  const profileAvatarUrlLifetime = 60 * 60 * 24 * 7;
  const profileAvatarTypes = new Map([
    ['image/jpeg', 'jpg'],
    ['image/png', 'png'],
    ['image/webp', 'webp'],
  ]);
  let client = null;
  let currentAccountUser = null;
  let profileAvatarRequest = 0;
  let profileAvatarBusy = false;
  let getCurrentUserId = () => null;
  let onSessionChange = () => {};
  let onBackToInventory = () => {};
  let onRecoveryComplete = () => {};
  let recoveryMode = false;
  let currentRoute = 'inventory';
  let routingInitialized = false;
  let accountDeletionInProgress = false;
  let sharingUserId = null;
  let sharingBusy = false;
  let shareListRequest = 0;
  const sharePermissions = { can_add: 'Add', can_edit: 'Edit', can_delete: 'Delete', can_order: 'Order' };

  function getRouteFromLocation(useHistoryState = false) {
    if (useHistoryState && window.history.state?.inventraRoute) {
      return ['account', 'summary'].includes(window.history.state.inventraRoute) ? window.history.state.inventraRoute : 'inventory';
    }
    const currentUrl = new URL(window.location.href);
    const currentPath = currentUrl.pathname.replace(/\/?$/, '/');
    return currentUrl.searchParams.get('route') === 'account' || currentPath === accountUrl.pathname
      ? 'account'
      : 'inventory';
  }

  function routeUrl() {
    return homeUrl;
  }

  function updateRouteHistory(route, method, returnToInventory = false) {
    const state = { inventraRoute: route, returnToInventory };
    window.history[`${method}State`](state, '', routeUrl().href);
  }

  function renderRoute({ loadShares = false, focus = false, previousRoute = null } = {}) {
    if (!routingInitialized) return;
    const signedIn = Boolean(getCurrentUserId());
    const showingAccount = currentRoute === 'account' && signedIn;
    const showingSummary = currentRoute === 'summary' && signedIn;
    const showingDetail = showingAccount || showingSummary;
    $('accountView').hidden = !showingAccount;
    $('summaryView').hidden = !showingSummary;
    $('accountBackButton').hidden = !showingDetail;
    $('brandMark').hidden = showingDetail;
    $('inventoryTools').hidden = !signedIn || showingDetail;
    $('inventoryView').hidden = !signedIn || showingDetail;
    $('accountSettingsButton').hidden = !signedIn;

    if (showingAccount) {
      if (loadShares && !sharingBusy) void loadInventoryShares();
      if (focus) $('accountTitle').focus();
    } else if (showingSummary) {
      if (focus) $('summaryTitle').focus();
      document.dispatchEvent(new CustomEvent('inventra:open-summary'));
    } else if (signedIn && (previousRoute === 'account' || previousRoute === 'summary')) {
      $('accountSettingsButton').focus();
      onBackToInventory();
    }
  }

  function initializeRouting() {
    currentRoute = getRouteFromLocation();
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has('route') || currentRoute === 'account') {
      updateRouteHistory(currentRoute, 'replace');
    } else {
      window.history.replaceState(
        { inventraRoute: currentRoute, returnToInventory: false },
        '',
        currentUrl.href
      );
    }
    routingInitialized = true;
    window.addEventListener('popstate', () => {
      const previousRoute = currentRoute;
      currentRoute = getRouteFromLocation(true);
      renderRoute({
        loadShares: currentRoute === 'account',
        focus: currentRoute === 'account' || currentRoute === 'summary',
        previousRoute,
      });
    });
  }

  function navigateToRoute(route, method = 'push') {
    const previousRoute = currentRoute;
    if (route !== currentRoute) {
      currentRoute = route;
      updateRouteHistory(route, method, previousRoute === 'inventory' && route !== 'inventory' && method === 'push');
    }
    renderRoute({
      loadShares: route === 'account',
      focus: route === 'account' || route === 'summary',
      previousRoute,
    });
  }

  function backToInventory() {
    if (currentRoute !== 'inventory' && window.history.state?.returnToInventory) {
      window.history.back();
      return;
    }
    navigateToRoute('inventory', 'replace');
  }

  function showSignIn() {
    $('authTitle').textContent = 'Sign in to Inventra';
    $('authDescription').textContent = 'Sign in to access your inventory.';
    $('authForm').hidden = false;
    $('recoveryRequestForm').hidden = true;
    $('updatePasswordForm').hidden = true;
  }

  function updateDisplayName(user, updateInput = false) {
    const metadataName = user?.user_metadata?.display_name;
    const displayName = typeof metadataName === 'string' ? metadataName.trim() : '';
    $('headerDisplayName').textContent = displayName || 'Account';
    if (updateInput) $('displayNameInput').value = displayName;
  }

  function showProfileAvatar(url) {
    const card = document.querySelector('.account-profile-card');
    card?.style.removeProperty('--profile-background-image');
    for (const [imageId, fallback] of [
      ['headerAvatarImage', $('accountSettingsButton').querySelector('.account-avatar svg')],
      ['profileAvatarImage', $('profileAvatarImage').previousElementSibling],
    ]) {
      const image = $(imageId);
      image.hidden = true;
      fallback.hidden = false;
      image.dataset.avatarUrl = url || '';
      if (url) {
        image.onload = () => {
          if (image.src !== image.dataset.avatarUrl) return;
          image.hidden = false;
          fallback.hidden = true;
          if (imageId === 'profileAvatarImage' && card) {
            card.style.setProperty('--profile-background-image', `url(${JSON.stringify(url)})`);
          }
        };
        image.src = url;
      } else {
        image.onload = null;
        image.removeAttribute('src');
        delete image.dataset.avatarUrl;
      }
    }
    $('chooseProfileAvatar').textContent = url ? 'Replace picture' : 'Upload picture';
  }

  async function refreshProfileAvatar(user) {
    const request = ++profileAvatarRequest;
    const userId = user?.id;
    const avatarPath = user?.user_metadata?.avatar_path;
    showProfileAvatar(null);
    if (!client || !userId || avatarPath == null) return true;
    if (typeof avatarPath !== 'string' || avatarPath.split('/').length !== 2 || !avatarPath.startsWith(`${userId}/`)) {
      $('profileAvatarMessage').textContent = 'Could not load profile picture: the saved image path is invalid.';
      return false;
    }
    try {
      const { data, error } = await client.storage
        .from(profileAvatarBucket)
        .createSignedUrl(avatarPath, profileAvatarUrlLifetime);
      if (error) throw error;
      if (request !== profileAvatarRequest || userId !== getCurrentUserId()) return false;
      showProfileAvatar(data.signedUrl);
      return true;
    } catch (error) {
      if (request === profileAvatarRequest && userId === getCurrentUserId()) {
        $('profileAvatarMessage').textContent = `Could not load profile picture: ${error.message}`;
      }
      return false;
    }
  }

  async function uploadProfileAvatar(file) {
    if (profileAvatarBusy) return;
    const extension = profileAvatarTypes.get(file.type);
    if (!extension) {
      $('profileAvatarMessage').textContent = 'Choose a JPEG, PNG, or WebP image.';
      return;
    }
    if (file.size === 0 || file.size > profileAvatarMaxBytes) {
      $('profileAvatarMessage').textContent = 'Choose an image no larger than 3 MB.';
      return;
    }
    if (!client?.storage || !currentAccountUser) {
      $('profileAvatarMessage').textContent = 'Profile picture upload is unavailable. Check your connection and reload.';
      return;
    }

    const user = currentAccountUser;
    const userId = user.id;
    const previousPath = user.user_metadata?.avatar_path;
    const button = $('chooseProfileAvatar');
    profileAvatarBusy = true;
    button.disabled = true;
    $('profileAvatarInput').disabled = true;
    $('profileAvatarMessage').textContent = 'Uploading profile picture…';
    try {
      const storage = client.storage.from(profileAvatarBucket);
      const path = `${userId}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await storage.upload(path, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false,
      });
      if (uploadError) throw uploadError;

      const { data, error: updateError } = await client.auth.updateUser({
        data: { avatar_path: path },
      });
      if (updateError) {
        const { error: cleanupError } = await storage.remove([path]);
        throw new Error(cleanupError
          ? `${updateError.message}; temporary image cleanup failed: ${cleanupError.message}`
          : updateError.message);
      }
      if (userId !== getCurrentUserId()) return;

      const loaded = await refreshProfileAvatar(data.user);
      if (!loaded) return;
      if (
        typeof previousPath === 'string'
        && previousPath.startsWith(`${userId}/`)
        && previousPath.split('/').length === 2
        && previousPath !== path
      ) {
        const { error: removeError } = await storage.remove([previousPath]);
        if (userId !== getCurrentUserId()) return;
        if (removeError) {
          $('profileAvatarMessage').textContent = `Picture updated, but the previous image could not be removed: ${removeError.message}`;
          return;
        }
      }
      $('profileAvatarMessage').textContent = 'Profile picture updated.';
    } catch (error) {
      if (userId === getCurrentUserId()) {
        $('profileAvatarMessage').textContent = `Could not upload profile picture: ${error.message}`;
      }
    } finally {
      if (userId === getCurrentUserId()) {
        profileAvatarBusy = false;
        button.disabled = false;
        $('profileAvatarInput').disabled = false;
      }
      $('profileAvatarInput').value = '';
    }
  }

  function applySession(session) {
    // Switch the authentication view immediately after the session changes.
    // Account details are populated afterwards and must not leave both screens visible.
    if (!recoveryMode) $('authView').hidden = Boolean(session?.user);
    currentAccountUser = session?.user || null;
    updateDisplayName(currentAccountUser, true);
    void refreshProfileAvatar(currentAccountUser);
    if (!session?.user && currentRoute === 'account') {
      currentRoute = 'inventory';
      updateRouteHistory(currentRoute, 'replace');
    }
    $('accountView').hidden = true;
    $('accountBackButton').hidden = true;
    $('brandMark').hidden = false;
    $('accountEmail').textContent = session?.user?.email || '';
    $('accountId').textContent = session?.user?.id || '';
    // Older cached account fragments may not include the account status region.
    let accountNotice = document.getElementById('accountNotice');
    if (!accountNotice) {
      accountNotice = document.createElement('p');
      accountNotice.id = 'accountNotice';
      accountNotice.className = 'account-delete-error';
      accountNotice.setAttribute('role', 'status');
      accountNotice.setAttribute('aria-live', 'polite');
      $('accountView').append(accountNotice);
    }
    accountNotice.textContent = '';
    const nextSharingUserId = session?.user?.id || null;
    if (nextSharingUserId !== sharingUserId) {
      sharingUserId = nextSharingUserId;
      profileAvatarBusy = false;
      $('chooseProfileAvatar').disabled = false;
      $('profileAvatarInput').disabled = false;
      $('profileAvatarMessage').textContent = '';
      $('profileAvatarInput').value = '';
      shareListRequest++;
      $('shareInventoryForm').reset();
      $('shareInventoryMessage').textContent = '';
      renderInventoryShares([]);
      $('inventoryShareEmpty').hidden = true;
      $('inventoryShareCount').hidden = true;
      $('inventoryShareLoading').hidden = true;
      $('inventoryShareRetry').hidden = true;
      $('inventoryShareListMessage').textContent = '';
      setSharingBusy(false);
    }
    $('displayNameMessage').textContent = '';
    if (recoveryMode) return;

    showSignIn();
    $('authView').hidden = Boolean(session?.user);
    $('authForm').reset();
    $('authMessage').textContent = '';
    $('recoveryRequestForm').reset();
    $('recoveryMessage').textContent = '';
    $('updatePasswordForm').reset();
    $('updatePasswordMessage').textContent = '';
    renderRoute({ loadShares: currentRoute === 'account' });
  }

  function renderInventoryShares(shares) {
    const list = $('inventoryShareList');
    const existing = new Map([...list.children].map(entry => [entry.dataset.shareId, entry]));
    const entries = [];

    for (const share of shares) {
      const prior = existing.get(share.shared_with_id);
      const saved = Object.keys(sharePermissions).map(name => share[name] ?? (name !== 'can_order' && share.access_level === 'editor'));
      if (prior?.dataset.email === share.email && prior.dataset.permissions === JSON.stringify(saved)) {
        entries.push(prior);
        continue;
      }
      const entry = document.createElement('li');
      entry.className = 'inventory-share-entry';
      entry.dataset.shareId = share.shared_with_id;
      entry.dataset.email = share.email;

      const form = document.createElement('form');
      form.className = 'inventory-share-permission-form';
      form.id = `share-permissions-${share.shared_with_id}`;
      form.hidden = true;
      form.setAttribute('aria-label', `Inventory access for ${share.email}`);

      const email = document.createElement('span');
      email.className = 'inventory-share-email';
      email.textContent = share.email;

      const badges = document.createElement('div');
      badges.className = 'inventory-share-badges';
      const details = document.createElement('div');
      details.className = 'inventory-share-details';
      details.append(email, badges);

      const row = document.createElement('button');
      row.className = 'inventory-share-row';
      row.type = 'button';
      row.setAttribute('aria-label', `Toggle permissions for ${share.email}`);
      row.setAttribute('aria-controls', form.id);
      row.setAttribute('aria-expanded', 'false');
      row.append(details);

      const permissions = $('shareInventoryPermissions').cloneNode(true);
      permissions.removeAttribute('id');
      [...permissions.querySelectorAll('input')].forEach((checkbox, index) => {
        checkbox.defaultChecked = saved[index];
        checkbox.checked = saved[index];
      });

      const message = document.createElement('p');
      message.className = 'account-profile-message';
      message.setAttribute('role', 'status');
      form.onchange = () => void saveInventorySharePermissions(form);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.removeShare = '';
      remove.setAttribute('aria-label', `Remove access for ${share.email}`);
      remove.textContent = 'Remove access';
      form.append(permissions, message, remove);
      entry.append(row, form);
      updateShareBadges(entry, form);
      entries.push(entry);
    }
    list.replaceChildren(...entries);
    updateShareCount();
  }

  function updateShareCount() {
    const count = $('inventoryShareList').children.length;
    $('inventoryShareCount').hidden = count === 0;
    $('inventoryShareCount').textContent = String(count);
    $('inventoryShareEmpty').hidden = count !== 0;
  }

  function updateShareBadges(entry, form) {
    const checkboxes = [...form.querySelectorAll('input')];
    entry.dataset.permissions = JSON.stringify(checkboxes.map(input => input.defaultChecked));
    const labels = checkboxes.filter(input => input.defaultChecked).map(input => sharePermissions[input.name]);
    const badges = (labels.length ? labels : ['View only']).map(label => {
      const badge = document.createElement('span');
      badge.className = 'inventory-share-badge';
      badge.textContent = label;
      return badge;
    });
    entry.querySelector('.inventory-share-badges').replaceChildren(...badges);
  }

  function showShareEditor(entry, open) {
    const form = entry.querySelector('form');
    const row = entry.querySelector('.inventory-share-row');
    row.setAttribute('aria-expanded', String(open));
    form.hidden = !open;
    if (open) {
      $('inventoryShareListMessage').textContent = '';
      form.querySelector('input').focus();
    } else {
      form.reset();
      form.querySelector('.account-profile-message').textContent = '';
      row.focus();
    }
  }

  async function loadInventoryShares() {
    const userId = getCurrentUserId();
    if (!client || !userId) return false;
    const request = ++shareListRequest;
    const isCurrent = () => request === shareListRequest && userId === getCurrentUserId();
    $('inventoryShareEmpty').hidden = true;
    $('inventoryShareLoading').hidden = false;
    $('inventoryShareRetry').hidden = true;
    $('inventoryShareListMessage').textContent = '';
    updateShareSubmitButton();
    try {
      const { data, error } = await client.rpc('list_inventory_shares');
      if (!isCurrent()) return false;
      if (error) throw error;
      renderInventoryShares(data || []);
      if (sharingBusy) setSharingBusy(true);
      return true;
    } catch {
      if (isCurrent()) {
        $('inventoryShareListMessage').textContent = 'Could not load the access list.';
        $('inventoryShareRetry').hidden = false;
      }
      return false;
    } finally {
      if (isCurrent()) {
        $('inventoryShareLoading').hidden = true;
        updateShareSubmitButton();
      }
    }
  }

  function permissionParams(form) {
    return {
      p_can_add: form.elements.can_add.checked,
      p_can_edit: form.elements.can_edit.checked,
      p_can_delete: form.elements.can_delete.checked,
      p_can_order: form.elements.can_order.checked,
    };
  }

  function updateShareSubmitButton() {
    $('shareInventoryForm').querySelector('[type="submit"]').disabled = sharingBusy || !$('inventoryShareLoading').hidden;
  }

  function setSharingBusy(busy) {
    sharingBusy = busy;
    for (const control of document.querySelectorAll('#shareInventoryForm input, #shareInventoryForm button, #inventoryShareList input, #inventoryShareList button, #inventoryShareRetry')) {
      control.disabled = busy;
    }
    updateShareSubmitButton();
  }

  async function saveInventorySharePermissions(form) {
    const entry = form.closest('li');
    const inputs = [...form.querySelectorAll('input[type="checkbox"]')];
    const previous = inputs.map(input => input.defaultChecked);
    if (inputs.every(input => input.checked === input.defaultChecked)) return;

    const message = form.querySelector('.account-profile-message');
    const saved = await changeInventoryShare({
      rpc: 'update_inventory_share_permissions',
      params: { p_shared_with_id: entry.dataset.shareId, ...permissionParams(form) },
      message,
      pending: 'Saving permissions…',
      failure: 'Could not save permissions',
    }, () => {
      for (const input of inputs) input.defaultChecked = input.checked;
      updateShareBadges(entry, form);
      message.textContent = `Permissions updated for ${entry.dataset.email}.`;
    });
    if (!saved) inputs.forEach((input, index) => { input.checked = previous[index]; });
  }

  async function changeInventoryShare({ rpc, params, message, pending, failure }, onSuccess) {
    const userId = getCurrentUserId();
    if (sharingBusy || !client || !userId) return false;
    setSharingBusy(true);
    message.textContent = pending;
    try {
      const { error } = await client.rpc(rpc, params);
      if (error) throw error;
      if (userId !== getCurrentUserId()) return false;
      await onSuccess();
      return true;
    } catch (error) {
      if (userId === getCurrentUserId()) message.textContent = `${failure}: ${error.message}`;
      return false;
    } finally {
      if (userId === getCurrentUserId()) setSharingBusy(false);
    }
  }

  async function authenticate(signUp) {
    if (!client) {
      $('authMessage').textContent = 'Unable to load sign-in. Check your connection and reload.';
      return;
    }
    const form = $('authForm');
    if (!form.reportValidity()) return;
    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;
    $('authMessage').textContent = signUp ? 'Creating account…' : 'Signing in…';
    for (const button of form.querySelectorAll('button')) button.disabled = true;
    try {
      const result = signUp
        ? await client.auth.signUp({ email, password })
        : await client.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (result.data.session) onSessionChange(result.data.session);
      if (signUp && !result.data.session) {
        $('authMessage').textContent = 'Check your email for a confirmation link, then sign in.';
      }
    } catch (error) {
      $('authMessage').textContent = error.name === 'AbortError' || /aborted|aborterror/i.test(error.message || '')
        ? 'Sign-in took too long. Check your connection and try again.'
        : error.message;
    } finally {
      for (const button of form.querySelectorAll('button')) button.disabled = false;
    }
  }

  async function signInWithGoogle() {
    if (!client) {
      $('authMessage').textContent = 'Unable to load sign-in. Check your connection and reload.';
      return;
    }
    const buttons = [...$('authForm').querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    $('authMessage').textContent = 'Connecting to Google…';
    try {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: homeUrl.href },
      });
      if (error) throw error;
    } catch (error) {
      $('authMessage').textContent = `Could not sign in with Google: ${error.message}`;
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  function bindProfileNavigation() {
    const closeProfileMenu = () => {
      $('profileMenu').hidden = true;
      $('accountSettingsButton').setAttribute('aria-expanded', 'false');
    };
    $('accountSettingsButton').onclick = () => {
      const opening = $('profileMenu').hidden;
      $('profileMenu').hidden = !opening;
      $('accountSettingsButton').setAttribute('aria-expanded', String(opening));
    };
    $('openAccountSettings').onclick = () => {
      closeProfileMenu();
      $('shareInventoryMessage').textContent = '';
      navigateToRoute('account');
    };
    $('openInventorySummary').onclick = () => {
      closeProfileMenu();
      navigateToRoute('summary');
    };
    document.addEventListener('click', event => {
      if (!event.target.closest('#profileMenu, #accountSettingsButton')) closeProfileMenu();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !$('profileMenu').hidden) {
        closeProfileMenu();
        $('accountSettingsButton').focus();
      }
    });
    $('accountBackButton').onclick = backToInventory;
  }

  function bindAccountUi() {
    for (const image of document.querySelectorAll('#headerAvatarImage, #profileAvatarImage')) {
      image.onerror = () => {
        if (image.src !== image.dataset.avatarUrl) return;
        image.hidden = true;
        image.previousElementSibling.hidden = false;
        $('chooseProfileAvatar').textContent = 'Upload picture';
        $('profileAvatarMessage').textContent = 'Could not display the profile picture. Upload it again to replace it.';
      };
    }

    $('authForm').onsubmit = event => {
      event.preventDefault();
      void authenticate(false);
    };
    $('googleSignIn').onclick = () => void signInWithGoogle();
    $('signUp').onclick = () => void authenticate(true);
    $('forgotPassword').onclick = () => {
      $('recoveryEmail').value = $('authForm').elements.email.value.trim();
      $('authTitle').textContent = 'Reset your password';
      $('authDescription').textContent = 'Enter your email and we’ll send a password reset link if an account exists.';
      $('authForm').hidden = true;
      $('recoveryRequestForm').hidden = false;
      $('recoveryEmail').focus();
    };
    $('cancelRecovery').onclick = () => {
      showSignIn();
      $('recoveryMessage').textContent = '';
      $('authForm').elements.email.focus();
    };
    $('recoveryRequestForm').onsubmit = async event => {
      event.preventDefault();
      if (!client) {
        $('recoveryMessage').textContent = 'Unable to load sign-in. Check your connection and reload.';
        return;
      }
      const form = $('recoveryRequestForm');
      if (!form.reportValidity()) return;
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      $('recoveryMessage').textContent = 'Sending reset link…';
      try {
        const redirectTo = new URL(window.location.href);
        redirectTo.search = '';
        redirectTo.hash = '';
        const { error } = await client.auth.resetPasswordForEmail($('recoveryEmail').value.trim(), {
          redirectTo: redirectTo.toString(),
        });
        if (error) throw error;
        $('recoveryMessage').textContent = 'If an account exists for that email, a password reset link will arrive shortly.';
      } catch (error) {
        $('recoveryMessage').textContent = `Could not send reset link: ${error.message}`;
      } finally {
        submit.disabled = false;
      }
    };

    $('updatePasswordForm').onsubmit = async event => {
      event.preventDefault();
      if (!client) {
        $('updatePasswordMessage').textContent = 'Unable to load sign-in. Check your connection and reload.';
        return;
      }
      const form = $('updatePasswordForm');
      if (!form.reportValidity()) return;
      const password = $('newPassword').value;
      if (password !== $('confirmNewPassword').value) {
        $('updatePasswordMessage').textContent = 'Passwords do not match.';
        $('confirmNewPassword').focus();
        return;
      }
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      $('updatePasswordMessage').textContent = 'Updating password…';
      try {
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        recoveryMode = false;
        $('updatePasswordMessage').textContent = '';
        navigateToRoute('inventory', 'replace');
        onRecoveryComplete();
      } catch (error) {
        $('updatePasswordMessage').textContent = `Could not update password: ${error.message}`;
      } finally {
        submit.disabled = false;
      }
    };

    $('displayNameForm').onsubmit = async event => {
      event.preventDefault();
      if (!client) {
        $('displayNameMessage').textContent = 'Unable to load account settings. Check your connection and reload.';
        return;
      }
      const form = $('displayNameForm');
      if (!form.reportValidity()) return;
      const displayName = $('displayNameInput').value.trim();
      if (!displayName) {
        $('displayNameMessage').textContent = 'Enter a display name.';
        $('displayNameInput').focus();
        return;
      }
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      $('displayNameMessage').textContent = 'Saving display name…';
      try {
        const { data, error } = await client.auth.updateUser({ data: { display_name: displayName } });
        if (error) throw error;
        updateDisplayName(data.user, true);
        $('displayNameMessage').textContent = 'Display name saved.';
      } catch (error) {
        $('displayNameMessage').textContent = `Could not save display name: ${error.message}`;
      } finally {
        submit.disabled = false;
      }
    };

    $('chooseProfileAvatar').onclick = () => $('profileAvatarInput').click();
    $('profileAvatarInput').onchange = event => {
      const input = event.currentTarget;
      const file = input.files?.[0];
      input.value = '';
      if (file) void uploadProfileAvatar(file);
    };

    $('shareInventoryForm').onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      if (form.querySelector('[type="submit"]').disabled || !form.reportValidity()) return;
      const message = $('shareInventoryMessage');
      const email = $('shareInventoryEmail').value.trim();
      const existing = [...$('inventoryShareList').children].find(entry => entry.dataset.email.toLowerCase() === email.toLowerCase());
      if (existing) {
        message.textContent = 'This account already has access. Update its permissions below.';
        showShareEditor(existing, true);
        return;
      }
      void changeInventoryShare({
        rpc: 'share_inventory_with_email',
        params: {
          p_email: email,
          ...permissionParams(form),
        },
        message,
        pending: 'Saving access…',
        failure: 'Could not share inventory',
      }, async () => {
        form.reset();
        message.textContent = 'Access granted.';
        await loadInventoryShares();
      });
    };

    $('inventoryShareList').onsubmit = event => event.preventDefault();

    $('inventoryShareList').onclick = async event => {
      const button = event.target.closest('button');
      if (!button || sharingBusy) return;
      const entry = button.closest('li');
      if (button.classList.contains('inventory-share-row')) {
        showShareEditor(entry, entry.querySelector('form').hidden);
        return;
      }
      if (!button.hasAttribute('data-remove-share')) return;
      const email = entry.dataset.email;
      if (!window.confirm(`Remove inventory access for ${email}?`)) return;
      const form = button.form;
      const message = form.querySelector('.account-profile-message');
      const removed = await changeInventoryShare({
        rpc: 'remove_inventory_share',
        params: { p_shared_with_id: entry.dataset.shareId },
        message,
        pending: 'Removing access…',
        failure: 'Could not remove access',
      }, () => {
        entry.remove();
        updateShareCount();
        $('inventoryShareListMessage').textContent = `Access removed for ${email}.`;
      });
      if (removed && !$('accountView').hidden) {
        const nextControl = $('inventoryShareList').querySelector('.inventory-share-row:not([hidden])') || $('shareInventoryEmail');
        nextControl.focus();
      }
    };

    $('inventoryShareRetry').onclick = () => void loadInventoryShares();
    $('signOut').onclick = async () => {
      if (!client) return;
      const { error } = await client.auth.signOut();
      if (error) $('accountNotice').textContent = `Could not sign out: ${error.message}`;
    };

    $('deleteAccount').onclick = () => {
      $('deleteAccountForm').reset();
      $('deleteAccountError').textContent = '';
      $('deleteAccountHint').textContent = 'The permanent delete button unlocks when you type DELETE exactly.';
      $('confirmAccountDeletion').textContent = 'Permanently delete account';
      $('confirmAccountDeletion').disabled = true;
      $('deleteAccountForm').removeAttribute('aria-busy');
      $('deleteAccountDialog').showModal();
      $('deleteAccountConfirmation').focus();
    };
    $('deleteAccountConfirmation').oninput = () => {
      $('deleteAccountError').textContent = '';
      $('confirmAccountDeletion').disabled = accountDeletionInProgress
        || $('deleteAccountConfirmation').value !== 'DELETE';
    };
    $('cancelAccountDeletion').onclick = () => {
      if (!accountDeletionInProgress) $('deleteAccountDialog').close();
    };
    $('deleteAccountDialog').addEventListener('cancel', event => {
      if (accountDeletionInProgress) event.preventDefault();
    });
    $('deleteAccountForm').onsubmit = async event => {
      event.preventDefault();
      if (accountDeletionInProgress || !client || !getCurrentUserId()) return;
      if ($('deleteAccountConfirmation').value !== 'DELETE') {
        $('deleteAccountError').textContent = 'Type DELETE to confirm.';
        return;
      }
      accountDeletionInProgress = true;
      $('confirmAccountDeletion').disabled = true;
      $('cancelAccountDeletion').disabled = true;
      $('deleteAccountError').textContent = '';
      $('deleteAccountForm').setAttribute('aria-busy', 'true');
      $('deleteAccountHint').textContent = 'Deleting your account…';
      $('confirmAccountDeletion').textContent = 'Deleting account…';
      let deleted = false;
      try {
        const { error } = await client.rpc('delete_own_account');
        if (error) throw error;
        deleted = true;
        const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
        onSessionChange(null);
        navigateToRoute('inventory', 'replace');
        $('deleteAccountDialog').close();
        $('authMessage').textContent = signOutError
          ? 'Your account was deleted. Clear this site’s saved data to remove the local session.'
          : 'Your account was deleted.';
      } catch (error) {
        if (deleted) {
          onSessionChange(null);
          navigateToRoute('inventory', 'replace');
          $('deleteAccountDialog').close();
          $('authMessage').textContent = 'Your account was deleted. Clear this site’s saved data to remove the local session.';
        } else {
          $('deleteAccountError').textContent = `Could not delete account: ${error.message}`;
        }
      } finally {
        accountDeletionInProgress = false;
        $('deleteAccountForm').removeAttribute('aria-busy');
        $('deleteAccountHint').textContent = 'The permanent delete button unlocks when you type DELETE exactly.';
        $('confirmAccountDeletion').textContent = 'Permanently delete account';
        $('confirmAccountDeletion').disabled = $('deleteAccountConfirmation').value !== 'DELETE';
        $('cancelAccountDeletion').disabled = false;
      }
    };
  }

  window.InventraAccount = {
    async init(options) {
      client = options.client;
      getCurrentUserId = options.getCurrentUserId;
      onSessionChange = options.onSessionChange;
      onBackToInventory = options.onBackToInventory;
      onRecoveryComplete = options.onRecoveryComplete;
      try {
        const response = await fetch(new URL('assets/fragments/account.html', appBaseUrl), { cache: 'no-store' });
        if (!response.ok) throw new Error(`Account screen request failed (${response.status}).`);
        $('accountScreenMount').innerHTML = await response.text();
      } catch (error) {
        const mount = $('accountScreenMount');
        mount.textContent = `Unable to load account screen: ${error.message}`;
        mount.setAttribute('role', 'alert');
        return;
      }
      initializeRouting();
      bindProfileNavigation();
      bindAccountUi();
      if (!client) {
        $('authMessage').textContent = 'Unable to load sign-in. Check your connection and reload.';
        return;
      }
      client.auth.onAuthStateChange((event, session) => {
        setTimeout(() => {
          onSessionChange(session);
          if (event === 'USER_UPDATED') updateDisplayName(session?.user, true);
          if (event === 'PASSWORD_RECOVERY') {
            recoveryMode = true;
            $('authTitle').textContent = 'Choose a new password';
            $('authDescription').textContent = 'Enter and confirm your new password.';
            $('authView').hidden = false;
            $('authForm').hidden = true;
            $('recoveryRequestForm').hidden = true;
            $('updatePasswordForm').reset();
            $('updatePasswordMessage').textContent = '';
            $('updatePasswordForm').hidden = false;
            $('inventoryTools').hidden = true;
            $('inventoryView').hidden = true;
            $('accountSettingsButton').hidden = true;
            $('accountView').hidden = true;
            $('newPassword').focus();
          }
        }, 0);
      });
    },
    applySession,
  };
})();
