'use strict';

/**
 * Public Hearings CMS - admin frontend.
 * Talks to the Node backend at the same origin; no build step, no framework.
 */
(function () {
  var PAGE_SIZE = 25;

  var state = {
    user: null,
    offset: 0,
    items: [],
    total: 0,
    editingId: null,
    uploads: 0,
    q: '',
    status: '',
    office: '',
  };

  var el = {};

  /* ---------------------------------------------------------------- */
  /* utilities                                                         */
  /* ---------------------------------------------------------------- */

  function $(id) {
    return document.getElementById(id);
  }

  function api(path, options) {
    var config = options || {};
    config.credentials = 'same-origin';
    if (config.body !== undefined && typeof config.body !== 'string') {
      config.headers = Object.assign({ 'Content-Type': 'application/json' }, config.headers || {});
      config.body = JSON.stringify(config.body);
    }

    return fetch(path, config).then(function (response) {
      return response.json().catch(function () {
        return {};
      }).then(function (data) {
        if (!response.ok) {
          if (response.status === 401 && state.user) {
            state.user = null;
            showLogin('Your session expired. Please sign in again.');
          }
          var error = new Error(data.error || 'Request failed (' + response.status + ')');
          error.status = response.status;
          throw error;
        }
        return data;
      });
    });
  }

  var toastTimer = null;
  function toast(message, isError) {
    el.toast.textContent = message;
    el.toast.classList.toggle('toast-error', Boolean(isError));
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.hidden = true;
    }, 4000);
  }

  function formatDisplayDate(iso) {
    if (!iso) return '';
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    return match ? match[3] + '.' + match[2] + '.' + match[1] : iso;
  }

  /* ---------------------------------------------------------------- */
  /* auth                                                              */
  /* ---------------------------------------------------------------- */

  function showLogin(message) {
    el.loginView.hidden = false;
    el.appView.hidden = true;
    el.who.hidden = true;
    el.logout.hidden = true;
    el.settingsBtn.hidden = true;
    el.settingsView.hidden = true;
    el.hearingsView.hidden = false;
    if (message) {
      el.notice.textContent = message;
      el.notice.hidden = false;
    }
    el.loginUsername.focus();
  }

  function showApp() {
    el.loginView.hidden = true;
    el.appView.hidden = false;
    el.notice.hidden = true;
    el.who.hidden = false;
    el.who.textContent = state.user.username;
    el.logout.hidden = false;
    el.settingsBtn.hidden = false;
  }

  function boot() {
    api('/api/auth/me')
      .then(function (session) {
        state.user = session;
        showApp();
        return Promise.all([loadOffices(), loadList()]);
      })
      .catch(function () {
        showLogin();
      });
  }

  function login(event) {
    event.preventDefault();
    el.loginError.hidden = true;
    el.loginSubmit.disabled = true;

    api('/api/auth/login', {
      method: 'POST',
      body: {
        username: el.loginUsername.value.trim(),
        password: el.loginPassword.value,
      },
    })
      .then(function (session) {
        state.user = session;
        el.loginPassword.value = '';
        showApp();
        return Promise.all([loadOffices(), loadList()]);
      })
      .catch(function (error) {
        el.loginError.textContent = error.message;
        el.loginError.hidden = false;
      })
      .finally(function () {
        el.loginSubmit.disabled = false;
      });
  }

  function logout() {
    api('/api/auth/logout', { method: 'POST' })
      .catch(function () {})
      .finally(function () {
        state.user = null;
        state.items = [];
        showLogin();
      });
  }

  /* ---------------------------------------------------------------- */
  /* settings: views                                                     */
  /* ---------------------------------------------------------------- */

  function showHearings() {
    el.settingsView.hidden = true;
    el.hearingsView.hidden = false;
  }

  function showSettings() {
    el.hearingsView.hidden = true;
    el.settingsView.hidden = false;
    el.settingsUser.textContent = state.user ? state.user.username : '';
    el.pwError.hidden = true;
    loadUploads().catch(function (error) {
      el.uploadsSummary.textContent = '';
      toast(error.message, true);
    });
  }

  /* ---------------------------------------------------------------- */
  /* settings: change password                                          */
  /* ---------------------------------------------------------------- */

  function showPasswordError(message) {
    el.pwError.textContent = message;
    el.pwError.hidden = false;
  }

  function changePassword(event) {
    event.preventDefault();
    el.pwError.hidden = true;

    var current = el.pwCurrent.value;
    var next = el.pwNew.value;

    if (!current) return showPasswordError('Enter your current password.');
    if (next.length < 8) return showPasswordError('The new password must be at least 8 characters.');
    if (next !== el.pwConfirm.value) return showPasswordError('The two new passwords do not match.');

    el.pwSave.disabled = true;

    api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: current, newPassword: next },
    })
      .then(function () {
        el.pwCurrent.value = '';
        el.pwNew.value = '';
        el.pwConfirm.value = '';
        toast('Password changed.');
      })
      .catch(function (error) {
        showPasswordError(error.message);
      })
      .finally(function () {
        el.pwSave.disabled = false;
      });
  }

  /* ---------------------------------------------------------------- */
  /* settings: uploaded files                                          */
  /* ---------------------------------------------------------------- */

  function formatBytes(bytes) {
    var size = Number(bytes) || 0;
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    return (size / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function loadUploads() {
    el.uploadsSummary.textContent = 'Loading\u2026';

    return api('/api/admin/uploads').then(function (data) {
      renderUploads(data || {});
    });
  }

  function renderUploads(data) {
    var items = data.items || [];
    el.uploadRows.innerHTML = '';

    el.uploadsSummary.textContent =
      items.length === 0
        ? 'No files have been uploaded yet.'
        : items.length +
          (items.length === 1 ? ' file' : ' files') +
          ' \u00b7 ' +
          formatBytes(data.totalSize) +
          ' in total';

    if (items.length === 0) {
      var emptyRow = document.createElement('tr');
      var emptyCell = cell(emptyRow, 'Documents uploaded while editing a hearing appear here.', 'empty');
      emptyCell.colSpan = 5;
      el.uploadRows.appendChild(emptyRow);
      return;
    }

    items.forEach(function (file) {
      var row = document.createElement('tr');

      var name = document.createElement('a');
      name.href = file.url;
      name.target = '_blank';
      name.rel = 'noopener';
      name.className = 'file-name';
      name.textContent = file.name;
      cell(row, name);

      cell(row, formatBytes(file.size), 'col-size');
      cell(row, new Date(file.modifiedAt).toLocaleString(), 'col-date');

      var usedBy = file.usedBy || [];
      var usage = document.createElement('span');
      usage.className = 'usage';
      usage.textContent =
        usedBy.length === 0
          ? 'Not used'
          : usedBy.length + (usedBy.length === 1 ? ' hearing' : ' hearings');
      if (usedBy.length > 0) {
        usage.title = usedBy
          .map(function (hearing) { return '#' + hearing.id + ' ' + hearing.title; })
          .join('\n');
      }
      cell(row, usage);

      var actions = document.createElement('div');
      actions.className = 'row-actions';

      var open = document.createElement('a');
      open.className = 'btn btn-ghost';
      open.href = file.url;
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = 'Open';

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-danger-ghost';
      remove.textContent = 'Delete';
      remove.addEventListener('click', function () {
        removeUpload(file, remove);
      });

      actions.appendChild(open);
      actions.appendChild(remove);
      cell(row, actions, 'col-actions');

      el.uploadRows.appendChild(row);
    });
  }

  function removeUpload(file, button) {
    var usedBy = (file.usedBy || []).length;
    var question =
      usedBy === 0
        ? 'Delete "' + file.name + '"?\n\nThis cannot be undone.'
        : '"' +
          file.name +
          '" is still attached to ' +
          usedBy +
          (usedBy === 1 ? ' hearing' : ' hearings') +
          '.\n\nDeleting it leaves those hearings with a broken document link. Delete anyway?';

    if (!window.confirm(question)) return;

    button.disabled = true;
    var path =
      '/api/admin/uploads/' +
      encodeURIComponent(file.name) +
      (usedBy > 0 ? '?force=1' : '');

    api(path, { method: 'DELETE' })
      .then(function () {
        toast('File deleted.');
        return loadUploads();
      })
      .catch(function (error) {
        toast(error.message, true);
      })
      .finally(function () {
        button.disabled = false;
      });
  }

  /* ---------------------------------------------------------------- */
  /* list                                                              */
  /* ---------------------------------------------------------------- */

  function loadOffices() {
    return api('/api/offices').then(function (data) {
      var offices = data.items || [];
      var selected = state.office;

      el.filterOffice.innerHTML = '';
      el.officeList.innerHTML = '';

      var all = document.createElement('option');
      all.value = '';
      all.textContent = 'All regional offices';
      el.filterOffice.appendChild(all);

      offices.forEach(function (office) {
        var filterOption = document.createElement('option');
        filterOption.value = office.office;
        filterOption.textContent = office.office + ' (' + office.count + ')';
        el.filterOffice.appendChild(filterOption);

        var dataOption = document.createElement('option');
        dataOption.value = office.office;
        el.officeList.appendChild(dataOption);
      });

      el.filterOffice.value = selected;
    });
  }

  function loadList() {
    var params = new URLSearchParams();
    params.set('limit', String(PAGE_SIZE));
    params.set('offset', String(state.offset));
    if (state.q) params.set('q', state.q);
    if (state.status) params.set('status', state.status);
    if (state.office) params.set('office', state.office);

    return api('/api/admin/hearings?' + params.toString()).then(function (data) {
      state.items = data.items || [];
      state.total = data.total || 0;
      renderRows();
      renderStats(data.stats || {});
    });
  }

  function renderStats(stats) {
    el.stats.innerHTML = '';
    var pills = [
      (stats.total || 0) + ' hearings',
      (stats.published || 0) + ' published',
      (stats.draft || 0) + ' draft',
    ];

    if (stats.lastUpdated) {
      pills.push('last change ' + new Date(stats.lastUpdated).toLocaleString());
    }

    pills.forEach(function (label) {
      var pill = document.createElement('span');
      pill.className = 'pill';
      pill.textContent = label;
      el.stats.appendChild(pill);
    });
  }

  function cell(row, textContent, className) {
    var td = document.createElement('td');
    if (className) td.className = className;
    if (textContent instanceof Node) td.appendChild(textContent);
    else td.textContent = textContent == null ? '' : String(textContent);
    row.appendChild(td);
    return td;
  }

  function renderRows() {
    el.rows.innerHTML = '';

    if (state.items.length === 0) {
      var emptyRow = document.createElement('tr');
      var emptyCell = cell(emptyRow, 'No hearings match these filters.', 'empty');
      emptyCell.colSpan = 8;
      el.rows.appendChild(emptyRow);
      renderPager();
      return;
    }

    state.items.forEach(function (hearing, index) {
      var row = document.createElement('tr');

      cell(row, state.offset + index + 1, 'col-no');
      cell(row, hearing.title);
      cell(row, hearing.hearingDateText || formatDisplayDate(hearing.hearingDate), 'col-date');
      cell(row, hearing.timeVenue || '');
      cell(row, hearing.regionalOffice || '');

      var docs = document.createElement('a');
      docs.href = '#';
      docs.textContent = String((hearing.documents || []).length);
      docs.title = (hearing.documents || []).map(function (doc) { return doc.label || doc.url; }).join('\n');
      docs.addEventListener('click', function (event) {
        event.preventDefault();
        openEditor(hearing);
      });
      cell(row, docs, 'col-docs');

      var badge = document.createElement('span');
      badge.className = 'badge badge-' + (hearing.status === 'draft' ? 'draft' : 'published');
      badge.textContent = hearing.status === 'draft' ? 'Draft' : 'Published';
      cell(row, badge, 'col-status');

      var actions = document.createElement('div');
      actions.className = 'row-actions';

      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost';
      edit.textContent = 'Edit';
      edit.addEventListener('click', function () { openEditor(hearing); });

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-danger-ghost';
      remove.textContent = 'Delete';
      remove.addEventListener('click', function () { removeHearing(hearing); });

      actions.appendChild(edit);
      actions.appendChild(remove);
      cell(row, actions, 'col-actions');

      el.rows.appendChild(row);
    });

    renderPager();
  }

  function renderPager() {
    var from = state.total === 0 ? 0 : state.offset + 1;
    var to = Math.min(state.offset + PAGE_SIZE, state.total);
    el.pageInfo.textContent = from + '\u2013' + to + ' of ' + state.total;
    el.prevPage.disabled = state.offset === 0;
    el.nextPage.disabled = state.offset + PAGE_SIZE >= state.total;
  }

  /* ---------------------------------------------------------------- */
  /* editor                                                            */
  /* ---------------------------------------------------------------- */

  function fileNameFromUrl(url) {
    var name = String(url || '').split('/').pop();
    try {
      name = decodeURIComponent(name);
    } catch (error) {
      /* keep the raw name when it is not valid percent-encoding */
    }
    return name || url;
  }

  /** Points the row at an already-uploaded document and shows its link. */
  function setDocFile(row, url, name) {
    row.querySelector('.doc-url').value = url || '';
    var link = row.querySelector('.doc-link');
    if (url) {
      link.href = url;
      link.textContent = name || fileNameFromUrl(url);
      link.hidden = false;
    } else {
      link.hidden = true;
      link.removeAttribute('href');
      link.textContent = '';
    }
  }

  /** Uploads one document; the file itself is stored by the backend. */
  function uploadFile(file) {
    return fetch('/api/admin/uploads?name=' + encodeURIComponent(file.name), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    }).then(function (response) {
      return response.json().catch(function () {
        return {};
      }).then(function (data) {
        if (!response.ok) {
          if (response.status === 401 && state.user) {
            state.user = null;
            showLogin('Your session expired. Please sign in again.');
          }
          throw new Error(data.error || 'Upload failed (' + response.status + ')');
        }
        return data;
      });
    });
  }

  function addDocRow(doc) {
    var current = doc || {};
    var fragment = el.docTemplate.content.cloneNode(true);
    var row = fragment.querySelector('.doc-row');
    var status = row.querySelector('.doc-status');
    var fileInput = row.querySelector('.doc-file');

    row.querySelector('.doc-label').value = current.label || '';
    setDocFile(row, current.url || '', current.name || '');

    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;

      state.uploads += 1;
      el.save.disabled = true;
      status.textContent = 'Uploading ' + file.name + '\u2026';

      uploadFile(file)
        .then(function (result) {
          setDocFile(row, result.url, result.name);
          var labelInput = row.querySelector('.doc-label');
          if (!labelInput.value.trim()) {
            labelInput.value = String(result.name || '').replace(/\.[^.]+$/, '');
          }
          status.textContent = 'Uploaded';
        })
        .catch(function (error) {
          status.textContent = '';
          fileInput.value = '';
          toast(error.message, true);
        })
        .finally(function () {
          state.uploads -= 1;
          el.save.disabled = false;
        });
    });

    row.querySelector('.doc-remove').addEventListener('click', function () {
      row.remove();
    });

    el.docRows.appendChild(fragment);
    return row;
  }

  function openEditor(hearing) {
    state.editingId = hearing ? hearing.id : null;
    el.editorTitle.textContent = hearing ? 'Edit hearing #' + hearing.id : 'New hearing';
    el.formError.hidden = true;

    el.fTitle.value = hearing ? hearing.title : '';
    el.fDate.value = hearing && hearing.hearingDate ? hearing.hearingDate : '';
    el.fVenue.value = hearing ? hearing.timeVenue : '';
    el.fActivity.value = hearing ? hearing.lineOfActivity : '';
    el.fOffice.value = hearing ? hearing.regionalOffice : '';
    el.fStatus.value = hearing && hearing.status === 'draft' ? 'draft' : 'published';

    el.docRows.innerHTML = '';
    var documents = hearing && hearing.documents ? hearing.documents : [];
    if (documents.length === 0) addDocRow();
    else documents.forEach(function (doc) { addDocRow(doc); });

    if (typeof el.editor.showModal === 'function') el.editor.showModal();
    else el.editor.setAttribute('open', '');
    el.fTitle.focus();
  }

  function closeEditor() {
    if (typeof el.editor.close === 'function') el.editor.close();
    else el.editor.removeAttribute('open');
    state.editingId = null;
  }

  function collectForm() {
    var documents = [];
    Array.prototype.forEach.call(el.docRows.querySelectorAll('.doc-row'), function (row) {
      var url = row.querySelector('.doc-url').value.trim();
      if (!url) return;
      documents.push({
        label: row.querySelector('.doc-label').value.trim(),
        url: url,
      });
    });

    return {
      title: el.fTitle.value.trim(),
      hearingDate: el.fDate.value,
      timeVenue: el.fVenue.value.trim(),
      lineOfActivity: el.fActivity.value.trim(),
      regionalOffice: el.fOffice.value.trim(),
      status: el.fStatus.value,
      documents: documents,
    };
  }

  function saveHearing(event) {
    event.preventDefault();
    el.formError.hidden = true;

    var payload = collectForm();
    if (!payload.title) {
      el.formError.textContent = 'A hearing name/location is required.';
      el.formError.hidden = false;
      el.fTitle.focus();
      return;
    }

    if (state.uploads > 0) {
      el.formError.textContent = 'Wait for the file upload to finish before saving.';
      el.formError.hidden = false;
      return;
    }

    el.save.disabled = true;
    var editingId = state.editingId;
    var request = editingId
      ? api('/api/admin/hearings/' + editingId, { method: 'PUT', body: payload })
      : api('/api/admin/hearings', { method: 'POST', body: payload });

    request
      .then(function () {
        closeEditor();
        toast(editingId ? 'Hearing updated.' : 'Hearing created.');
        return Promise.all([loadList(), loadOffices()]);
      })
      .catch(function (error) {
        el.formError.textContent = error.message;
        el.formError.hidden = false;
      })
      .finally(function () {
        el.save.disabled = false;
      });
  }

  function removeHearing(hearing) {
    var confirmed = window.confirm(
      'Delete hearing #' + hearing.id + '?\n\n' + hearing.title + '\n\nThis cannot be undone.'
    );
    if (!confirmed) return;

    api('/api/admin/hearings/' + hearing.id, { method: 'DELETE' })
      .then(function () {
        toast('Hearing deleted.');
        if (state.items.length === 1 && state.offset >= PAGE_SIZE) state.offset -= PAGE_SIZE;
        return loadList();
      })
      .catch(function (error) {
        toast(error.message, true);
      });
  }

  /* ---------------------------------------------------------------- */
  /* wiring                                                            */
  /* ---------------------------------------------------------------- */

  var searchTimer = null;

  document.addEventListener('DOMContentLoaded', function () {
    el = {
      loginView: $('login-view'),
      appView: $('app-view'),
      loginForm: $('login-form'),
      loginUsername: $('login-username'),
      loginPassword: $('login-password'),
      loginError: $('login-error'),
      loginSubmit: $('login-submit'),
      who: $('who'),
      logout: $('logout'),
      settingsBtn: $('settings-btn'),
      hearingsView: $('hearings-view'),
      settingsView: $('settings-view'),
      backToHearings: $('back-to-hearings'),
      settingsUser: $('settings-user'),
      pwForm: $('password-form'),
      pwCurrent: $('pw-current'),
      pwNew: $('pw-new'),
      pwConfirm: $('pw-confirm'),
      pwError: $('pw-error'),
      pwSave: $('pw-save'),
      uploadRows: $('upload-rows'),
      uploadsSummary: $('uploads-summary'),
      refreshUploads: $('refresh-uploads'),
      notice: $('notice'),
      stats: $('stats'),
      search: $('search'),
      filterStatus: $('filter-status'),
      filterOffice: $('filter-office'),
      newHearing: $('new-hearing'),
      rows: $('rows'),
      prevPage: $('prev-page'),
      nextPage: $('next-page'),
      pageInfo: $('page-info'),
      editor: $('editor'),
      editorTitle: $('editor-title'),
      form: $('hearing-form'),
      fTitle: $('f-title'),
      fDate: $('f-date'),
      fVenue: $('f-venue'),
      fActivity: $('f-activity'),
      fOffice: $('f-office'),
      fStatus: $('f-status'),
      officeList: $('office-list'),
      docRows: $('doc-rows'),
      docTemplate: $('doc-row-template'),
      addDoc: $('add-doc'),
      formError: $('form-error'),
      save: $('save-hearing'),
      cancel: $('cancel-edit'),
      toast: $('toast'),
    };

    el.loginForm.addEventListener('submit', login);
    el.logout.addEventListener('click', logout);
    el.settingsBtn.addEventListener('click', showSettings);
    el.backToHearings.addEventListener('click', showHearings);
    el.pwForm.addEventListener('submit', changePassword);
    el.refreshUploads.addEventListener('click', function () {
      loadUploads().catch(function (error) { toast(error.message, true); });
    });
    el.newHearing.addEventListener('click', function () { openEditor(null); });
    el.form.addEventListener('submit', saveHearing);
    el.cancel.addEventListener('click', closeEditor);
    el.addDoc.addEventListener('click', function () { addDocRow(); });

    el.search.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        state.q = el.search.value.trim();
        state.offset = 0;
        loadList().catch(function (error) { toast(error.message, true); });
      }, 300);
    });

    el.filterStatus.addEventListener('change', function () {
      state.status = el.filterStatus.value;
      state.offset = 0;
      loadList().catch(function (error) { toast(error.message, true); });
    });

    el.filterOffice.addEventListener('change', function () {
      state.office = el.filterOffice.value;
      state.offset = 0;
      loadList().catch(function (error) { toast(error.message, true); });
    });

    el.prevPage.addEventListener('click', function () {
      state.offset = Math.max(0, state.offset - PAGE_SIZE);
      loadList().catch(function (error) { toast(error.message, true); });
    });

    el.nextPage.addEventListener('click', function () {
      state.offset += PAGE_SIZE;
      loadList().catch(function (error) { toast(error.message, true); });
    });

    boot();
  });
})();
