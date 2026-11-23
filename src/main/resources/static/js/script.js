/* ==========================================================================
   LifeLine frontend
   Talks to the Java (Spring Boot) backend:
     GET  /api/donors/search?bloodGroup=O%2B&city=Belagavi   find donors
     GET  /api/donors/{id}/contact                           show one donor's number
     POST /api/donors                                        register a donor
     POST /api/requests                                      submit a blood request
   ========================================================================== */
(() => {
  'use strict';

  // When Spring Boot serves this page (http://localhost:8080) the API is on the same address.
  // When the page is opened from disk or from VS Code Live Server, call the backend on port 8080.
  const API_BASE =
    location.protocol === 'file:' || ['5500', '5501', '3000', '5173'].includes(location.port)
      ? 'http://localhost:3000'
      : '';

  const $ = (selector, root = document) => root.querySelector(selector);

  const header = $('.site-header');
  const nav = $('#mainNav');
  const menuToggle = $('#menuToggle');
  const searchForm = $('#searchForm');
  const results = $('#searchResults');
  const donorForm = $('#donorForm');
  const requestForm = $('#requestForm');
  const toastBox = $('#toast');

  /* ---------- Small helpers ---------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // "an O+ donor", "a B+ donor"
  const article = (group) => (/^[AO]/.test(group) ? 'an' : 'a');

  // "9876543210" -> "98765 43210"
  const formatPhone = (phone) => (phone.length === 10 ? `${phone.slice(0, 5)} ${phone.slice(5)}` : phone);

  // "2026-11-20" -> "Nov 2026"
  function formatMonth(isoDate) {
    const date = new Date(`${isoDate}T00:00:00`);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  }

  // Today's date as yyyy-mm-dd in the visitor's own time zone
  function todayIso() {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 10);
  }

  /* ---------- Talking to the backend ---------- */

  class ApiError extends Error {
    constructor(message, fieldErrors) {
      super(message);
      this.fieldErrors = fieldErrors || {};
    }
  }

  async function api(path, { method = 'GET', body } = {}) {
    const options = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetch(API_BASE + path, options);
    } catch {
      throw new ApiError("Can't reach the LifeLine server. Start the Java backend, then try again.");
    }

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(
        (data && data.message) || `The server returned an error (${response.status}). Try again in a moment.`,
        data && data.errors
      );
    }
    return data;
  }

  /* ---------- Feedback: toast, busy buttons, form messages ---------- */

  let toastTimer;
  function toast(message, type = 'success') {
    if (!toastBox) return;
    toastBox.textContent = message;
    toastBox.classList.remove('success', 'error');
    toastBox.classList.add('show', type);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastBox.classList.remove('show'), 4200);
  }

  // Disables a button and shows a busy label; returns a function that restores it.
  function setBusy(button, busyText) {
    if (!button) return () => {};
    const original = button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = busyText;
    return () => {
      button.innerHTML = original;
      button.disabled = false;
      button.removeAttribute('aria-busy');
    };
  }

  function showMessage(target, text, type) {
    if (!target) return;
    target.textContent = text;
    target.className = type ? `form-message ${type}` : 'form-message';
  }

  function clearFieldErrors(form) {
    form.querySelectorAll('.field-error').forEach((note) => note.remove());
    form.querySelectorAll('[aria-invalid="true"]').forEach((field) => field.removeAttribute('aria-invalid'));
  }

  // Marks the fields the server rejected, e.g. { phone: "Enter a valid 10-digit mobile number." }
  function showFieldErrors(form, errors) {
    Object.entries(errors).forEach(([name, message]) => {
      const field = form.elements.namedItem(name);
      if (!(field instanceof HTMLElement)) return;
      field.setAttribute('aria-invalid', 'true');
      (field.closest('label') || field.parentElement).append(el('small', 'field-error', message));
    });
    const firstInvalid = form.querySelector('[aria-invalid="true"]');
    if (firstInvalid) firstInvalid.focus();
  }

  // Removes a field's error as soon as the person edits it
  function clearErrorOnEdit(form) {
    form.addEventListener('input', (event) => {
      const field = event.target;
      if (field.getAttribute('aria-invalid') !== 'true') return;
      field.removeAttribute('aria-invalid');
      const note = field.closest('label') && field.closest('label').querySelector('.field-error');
      if (note) note.remove();
    });
  }

  // Collects the form's named fields into an object, trimming text and converting numbers
  function readForm(form, numberFields = []) {
    const data = {};
    new FormData(form).forEach((value, key) => {
      data[key] = numberFields.includes(key) ? Number(value) : String(value).trim();
    });
    return data;
  }

  /* ---------- Header & navigation ---------- */

  function setMenu(open) {
    if (!nav || !menuToggle) return;
    nav.classList.toggle('open', open);
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.textContent = open ? '✕' : '☰';
  }

  if (menuToggle && nav) {
    menuToggle.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
    nav.addEventListener('click', (event) => {
      if (event.target.closest('a')) setMenu(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && nav.classList.contains('open')) {
        setMenu(false);
        menuToggle.focus();
      }
    });
    document.addEventListener('click', (event) => {
      if (nav.classList.contains('open') && !event.target.closest('.site-header')) setMenu(false);
    });
  }

  if (header) {
    const updateHeader = () => header.classList.toggle('scrolled', window.scrollY > 8);
    window.addEventListener('scroll', updateHeader, { passive: true });
    updateHeader();
  }

  // Highlight the menu link of the section currently in view
  if (nav && 'IntersectionObserver' in window) {
    const links = [...nav.querySelectorAll('a[href^="#"]')];
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          links.forEach((link) => {
            const isCurrent = link.getAttribute('href') === `#${entry.target.id}`;
            link.classList.toggle('active', isCurrent);
            if (isCurrent) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
          });
        });
      },
      { rootMargin: '-45% 0px -50% 0px' }
    );
    links.forEach((link) => {
      const section = document.querySelector(link.getAttribute('href'));
      if (section) observer.observe(section);
    });
  }

  /* ---------- Find a donor ---------- */

  function stateBox(type, message) {
    const box = el('div', `results-state ${type}`);
    if (type === 'loading') box.append(el('span', 'spinner'));
    box.append(el('p', '', message));
    return box;
  }

  function donorCard(donor) {
    const card = el('article', 'donor-card');

    const details = el('div', 'donor-details');
    details.append(el('h3', '', donor.name), el('p', 'donor-city', donor.city));
    if (donor.registeredOn) {
      details.append(el('p', 'donor-since', `Registered ${formatMonth(donor.registeredOn)}`));
    }
    const top = el('div', 'donor-top');
    top.append(el('span', 'blood-badge', donor.bloodGroup), details);

    const phone = el('span', 'donor-phone', donor.maskedPhone);
    const reveal = el('button', 'btn-reveal', 'Show number');
    reveal.type = 'button';
    reveal.setAttribute('aria-label', `Show ${donor.name}'s mobile number`);

    reveal.addEventListener('click', async () => {
      reveal.disabled = true;
      reveal.textContent = 'Loading…';
      try {
        const contact = await api(`/api/donors/${encodeURIComponent(donor.id)}/contact`);
        const number = el('a', 'donor-phone', formatPhone(contact.phone));
        number.href = `tel:+91${contact.phone}`;
        const call = el('a', 'btn-call', 'Call');
        call.href = number.href;
        call.setAttribute('aria-label', `Call${donor.name}`);
        phone.replaceWith(number);
        reveal.replaceWith();
        call.focus();
      } catch (error) {
        reveal.disabled = false;
        reveal.textContent = 'Show number';
        toast(error.message, 'error');
      }
    });

    const contactRow = el('div', 'donor-contact');
    contactRow.append(phone, reveal);
    card.append(top, contactRow);
    return card;
  }

  function emptyResults(bloodGroup, city) {
    const box = el('div', 'results-state empty');
    box.append(
      el('strong', '', `No registered ${bloodGroup} donors in ${city} yet.`),
      el('p', '', 'Try a nearby city, or submit a blood request so a coordinator can help. For urgent needs, contact a blood bank directly.')
    );

    const requestLink = el('a', 'btn btn-primary btn-sm', 'Request blood');
    requestLink.href = '#request';
    requestLink.addEventListener('click', () => prefillRequest(bloodGroup, city));

    const bankLink = el('a', 'btn btn-light btn-sm', 'Find blood banks');
    bankLink.href = '#blood-banks';

    const actions = el('div', 'state-actions');
    actions.append(requestLink, bankLink);
    box.append(actions);
    return box;
  }

  function renderResults(donors, bloodGroup, city) {
    if (!donors.length) {
      results.replaceChildren(emptyResults(bloodGroup, city));
      return;
    }
    const count = donors.length === 1 ? '1 donor' : `${donors.length} donors`;
    const grid = el('div', 'results-grid');
    donors.forEach((donor, index) => {
      const card = donorCard(donor);
      card.style.animationDelay = `${Math.min(index, 8) * 45}ms`;
      grid.append(card);
    });
    results.replaceChildren(el('p', 'results-summary', `${count} found for ${bloodGroup} in ${city}`), grid);
  }

  if (searchForm && results) {
    searchForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const cityInput = $('#searchCity');
      const bloodGroup = $('#searchGroup').value;
      const city = cityInput.value.trim();
      if (!city) {
        cityInput.value = '';
        searchForm.reportValidity();
        return;
      }

      const restore = setBusy(searchForm.querySelector('button[type="submit"]'), 'Searching…');
      results.replaceChildren(stateBox('loading', 'Searching registered donors…'));
      try {
        const params = new URLSearchParams({ bloodGroup, city });
        const donors = await api(`/api/donors/search?${params}`);
        renderResults(donors, bloodGroup, city);
      } catch (error) {
        results.replaceChildren(stateBox('error', error.message));
      } finally {
        restore();
      }
    });
  }

  // Fills the search form and runs it (used by "Show matching donors")
  function runSearch(bloodGroup, city) {
    if (!searchForm) return;
    $('#searchGroup').value = bloodGroup;
    $('#searchCity').value = city;
    $('#find').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (typeof searchForm.requestSubmit === 'function') searchForm.requestSubmit();
    else searchForm.dispatchEvent(new Event('submit', { cancelable: true }));
  }

  /* ---------- Become a donor ---------- */

  if (donorForm) {
    clearErrorOnEdit(donorForm);

    donorForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const message = $('#donorMessage');
      clearFieldErrors(donorForm);
      showMessage(message, '');

      const payload = readForm(donorForm, ['age']);
      const consentBox = donorForm.querySelector('input[type="checkbox"]');
      payload.consent = Boolean(consentBox && consentBox.checked);

      const restore = setBusy(donorForm.querySelector('button[type="submit"]'), 'Submitting…');
      try {
        const donor = await api('/api/donors', { method: 'POST', body: payload });
        donorForm.reset();
        const firstName = donor.name.split(' ')[0];
        showMessage(
          message,
          `Thank you, ${firstName}! You're now listed as ${article(donor.bloodGroup)} ${donor.bloodGroup} donor in ${donor.city}.`,
          'success'
        );
        toast('Donor registration submitted. Thank you!');
      } catch (error) {
        showFieldErrors(donorForm, error.fieldErrors);
        showMessage(message, error.message, 'error');
      } finally {
        restore();
      }
    });
  }

  /* ---------- Request blood ---------- */

  function prefillRequest(bloodGroup, city) {
    if (!requestForm) return;
    const group = requestForm.elements.namedItem('bloodGroup');
    const cityField = requestForm.elements.namedItem('city');
    if (group && !group.value) group.value = bloodGroup;
    if (cityField && !cityField.value) cityField.value = city;
  }

  if (requestForm) {
    clearErrorOnEdit(requestForm);

    const requiredBy = requestForm.elements.namedItem('requiredBy');
    if (requiredBy) requiredBy.min = todayIso();

    requestForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const message = $('#requestMessage');
      clearFieldErrors(requestForm);
      showMessage(message, '');

      const payload = readForm(requestForm, ['units']);
      const restore = setBusy(requestForm.querySelector('button[type="submit"]'), 'Submitting…');
      try {
        const saved = await api('/api/requests', { method: 'POST', body: payload });
        requestForm.reset();

        const matches = saved.matchingDonors;
        let text = `Blood request #${saved.id} submitted. `;
        text += matches > 0
          ? `${matches} registered ${saved.bloodGroup} ${matches === 1 ? 'donor' : 'donors'} in ${saved.city} ${matches === 1 ? 'matches' : 'match'} this request.`
          : `No registered ${saved.bloodGroup} donors in ${saved.city} yet.`;
        if (saved.urgency === 'Urgent') text += ' Because this is urgent, also call the hospital blood bank now.';
        showMessage(message, text, 'success');

        if (matches > 0) {
          const show = el('button', 'link-button', 'Show matching donors');
          show.type = 'button';
          show.addEventListener('click', () => runSearch(saved.bloodGroup, saved.city));
          message.append(' ', show);
        }
        toast(`Blood request #${saved.id} submitted.`);
      } catch (error) {
        showFieldErrors(requestForm, error.fieldErrors);
        showMessage(message, error.message, 'error');
      } finally {
        restore();
      }
    });
  }
})();
