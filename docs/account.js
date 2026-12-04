(() => {
  const $ = id => document.getElementById(id);
  let client = null;
  let getCurrentUserId = () => null;
  let onSessionChange = () => {};
  let onBackToInventory = () => {};
  let onRecoveryComplete = () => {};
  let recoveryMode = false;
  let accountDeletionInProgress = false;
  let sharingUserId = null;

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

  function applySession(session) {
    $('accountView').hidden = true;
    $('accountEmail').textContent = session?.user?.email || '';
    $('accountNotice').textContent = '';
    const nextSharingUserId = session?.user?.id || null;
    if (nextSharingUserId !== sharingUserId) {
      sharingUserId = nextSharingUserId;
      $('shareInventoryMessage').textContent = '';
      renderInventoryShares([]);
    }
    updateDisplayName(session?.user, true);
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
  }

  function renderInventoryShares(shares) {
    const list = $('inventoryShareList');
    list.replaceChildren();

    for (const share of shares) {
      const entry = document.createElement('li');
      entry.className = 'inventory-share-entry';

      const details = document.createElement('span');
      details.className = 'inventory-share-details';

      const email = document.createElement('span');
      email.className = 'inventory-share-email';
      email.textContent = share.email;

      const access = document.createElement('span');
      access.className = 'inventory-share-role';
      access.textContent = share.access_level === 'editor'
        ? 'Can add, edit, and delete items'
        : 'View only';
      details.append(email, access);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.shareId = share.shared_with_id;
      remove.setAttribute('aria-label', `Remove access for ${share.email}`);
      remove.textContent = 'Remove access';
      entry.append(details, remove);
      list.append(entry);
    }
  }

  async function loadInventoryShares() {
    if (!client || !getCurrentUserId()) return;
    const { data, error } = await client.rpc('list_inventory_shares');
    if (error) throw error;
    renderInventoryShares(data || []);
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
      if (signUp && !result.data.session) {
        $('authMessage').textContent = 'Check your email for a confirmation link, then sign in.';
      }
    } catch (error) {
      $('authMessage').textContent = error.message;
    } finally {
      for (const button of form.querySelectorAll('button')) button.disabled = false;
    }
  }

  function bindAccountUi() {
    $('authForm').onsubmit = event => {
      event.preventDefault();
      void authenticate(false);
    };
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

    $('shareInventoryForm').onsubmit = async event => {
      event.preventDefault();
      if (!client || !getCurrentUserId()) {
        $('shareInventoryMessage').textContent = 'Sign in to share your inventory.';
        return;
      }
      const form = $('shareInventoryForm');
      if (!form.reportValidity()) return;
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      $('shareInventoryMessage').textContent = 'Saving access…';
      try {
        const { error } = await client.rpc('share_inventory_with_email', {
          p_email: $('shareInventoryEmail').value.trim(),
          p_access_level: $('shareInventoryAccess').value,
        });
        if (error) throw error;
        $('shareInventoryEmail').value = '';
        $('shareInventoryMessage').textContent = 'Access saved.';
        try {
          await loadInventoryShares();
        } catch (error) {
          $('shareInventoryMessage').textContent = `Access was saved, but the list could not refresh: ${error.message}`;
        }
        onBackToInventory();
      } catch (error) {
        $('shareInventoryMessage').textContent = `Could not share inventory: ${error.message}`;
      } finally {
        submit.disabled = false;
      }
    };

    $('inventoryShareList').onclick = async event => {
      const button = event.target.closest('button[data-share-id]');
      if (!button || !client) return;
      const email = button.parentElement.querySelector('.inventory-share-email').textContent;
      if (!window.confirm(`Remove inventory access for ${email}?`)) return;
      button.disabled = true;
      $('shareInventoryMessage').textContent = 'Removing access…';
      try {
        const { error } = await client.rpc('remove_inventory_share', {
          p_shared_with_id: button.dataset.shareId,
        });
        if (error) throw error;
        $('shareInventoryMessage').textContent = 'Inventory access removed.';
        try {
          await loadInventoryShares();
        } catch (error) {
          $('shareInventoryMessage').textContent = `Access was removed, but the list could not refresh: ${error.message}`;
          button.disabled = false;
        }
        onBackToInventory();
      } catch (error) {
        $('shareInventoryMessage').textContent = `Could not remove access: ${error.message}`;
        button.disabled = false;
      }
    };

    $('accountSettingsButton').onclick = () => {
      $('inventoryTools').hidden = true;
      $('inventoryView').hidden = true;
      $('accountView').hidden = false;
      $('accountTitle').focus();
      $('shareInventoryMessage').textContent = '';
      void loadInventoryShares().catch(error => {
        $('shareInventoryMessage').textContent = `Could not load sharing settings: ${error.message}`;
      });
    };
    $('backToInventory').onclick = () => {
      $('accountView').hidden = true;
      $('inventoryTools').hidden = false;
      $('inventoryView').hidden = false;
      $('accountSettingsButton').focus();
      onBackToInventory();
    };
    $('signOut').onclick = async () => {
      if (!client) return;
      const { error } = await client.auth.signOut();
      if (error) $('accountNotice').textContent = `Could not sign out: ${error.message}`;
    };

    $('deleteAccount').onclick = () => {
      $('deleteAccountForm').reset();
      $('deleteAccountError').textContent = '';
      $('deleteAccountDialog').showModal();
      $('deleteAccountConfirmation').focus();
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
      let deleted = false;
      try {
        const { error } = await client.rpc('delete_own_account');
        if (error) throw error;
        deleted = true;
        const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
        onSessionChange(null);
        $('deleteAccountDialog').close();
        $('authMessage').textContent = signOutError
          ? 'Your account was deleted. Clear this site’s saved data to remove the local session.'
          : 'Your account was deleted.';
      } catch (error) {
        if (deleted) {
          onSessionChange(null);
          $('deleteAccountDialog').close();
          $('authMessage').textContent = 'Your account was deleted. Clear this site’s saved data to remove the local session.';
        } else {
          $('deleteAccountError').textContent = `Could not delete account: ${error.message}`;
        }
      } finally {
        accountDeletionInProgress = false;
        $('confirmAccountDeletion').disabled = false;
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
        const response = await fetch(new URL('account.html', window.location.href));
        if (!response.ok) throw new Error(`Account screen request failed (${response.status}).`);
        $('accountScreenMount').innerHTML = await response.text();
      } catch (error) {
        const mount = $('accountScreenMount');
        mount.textContent = `Unable to load account screen: ${error.message}`;
        mount.setAttribute('role', 'alert');
        return;
      }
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
