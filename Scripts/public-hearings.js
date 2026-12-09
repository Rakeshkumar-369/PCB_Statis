'use strict';

/**
 * Renders the public hearings table from the CMS API.
 *
 * The rows baked into PCBLive/ForPublic/PublicHearings.html stay in place as a
 * no-JavaScript / no-backend fallback: they are only replaced when the API
 * returns at least one published hearing.
 */
(function () {
  var API_BASE = window.APP_CMS_API_BASE || '';
  var ENDPOINT = API_BASE + '/api/hearings?limit=2000';
  var PDF_ICON = '../images/project/PDF-download-icon1.jpg';

  var table = document.getElementById('tblPublicHearings');
  if (!table || !table.tBodies || !table.tBodies.length) return;

  var tbody = table.tBodies[0];

  function cell(row, text) {
    var td = document.createElement('td');
    td.textContent = text == null ? '' : String(text);
    row.appendChild(td);
    return td;
  }

  function documentsCell(row, documents) {
    var td = document.createElement('td');

    (documents || []).forEach(function (doc) {
      var link = document.createElement('a');
      link.href = doc.url;
      link.target = '_blank';
      link.rel = 'noopener';

      var label = doc.label || doc.url.split('/').pop();
      link.title = label;
      link.setAttribute('aria-label', label);

      var icon = document.createElement('img');
      icon.src = PDF_ICON;
      icon.alt = 'PDF-download-icon';
      icon.width = 30;
      icon.height = 29;
      icon.className = 'alignnone';

      link.appendChild(icon);
      td.appendChild(link);
      td.appendChild(document.createTextNode('\n'));
    });

    row.appendChild(td);
  }

  function render(items) {
    var fragment = document.createDocumentFragment();

    items.forEach(function (hearing, index) {
      var row = document.createElement('tr');
      cell(row, index + 1);
      cell(row, hearing.title);
      cell(row, hearing.hearingDateText || hearing.hearingDate || '');
      cell(row, hearing.timeVenue || '');
      cell(row, hearing.lineOfActivity || '');
      cell(row, hearing.regionalOffice || '');
      documentsCell(row, hearing.documents);
      fragment.appendChild(row);
    });

    tbody.innerHTML = '';
    tbody.appendChild(fragment);
  }

  function showSource(meta) {
    var existing = document.getElementById('ph-live-note');
    if (existing) existing.remove();

    var note = document.createElement('p');
    note.id = 'ph-live-note';
    note.textContent = meta.lastUpdated
      ? 'Live data managed in the Public Hearings CMS. Last updated ' +
        new Date(meta.lastUpdated).toLocaleString('en-IN') + '.'
      : 'Live data managed in the Public Hearings CMS.';

    var wrapper = table.closest('.table-responsive1') || table.parentNode;
    wrapper.parentNode.insertBefore(note, wrapper.nextSibling);
  }

  fetch(ENDPOINT, { headers: { Accept: 'application/json' } })
    .then(function (response) {
      if (!response.ok) throw new Error('API responded with ' + response.status);
      return response.json();
    })
    .then(function (data) {
      var items = (data && data.items) || [];
      if (items.length === 0) return; // keep the static rows
      render(items);
      showSource(data);
    })
    .catch(function (error) {
      // Backend not running (e.g. static-only hosting): the static rows remain.
      if (window.console && console.info) {
        console.info('[public-hearings] using static table:', error.message);
      }
    });
})();
