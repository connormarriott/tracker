(function($){
  if (typeof MA2_TRACK_V2 === 'undefined') return;
  const ajax = (action, data) =>
    $.post(MA2_TRACK_V2.ajax, Object.assign({action, _ajax_nonce: MA2_TRACK_V2.nonce}, data));

  // ---- State ----
  let groupId = 0;
  let template = null;      // {id,name,status,columns:[...]}
  let columns  = [];
  let rangeDays = 30;
  
  // ---- Graph State ----
  let graphMetrics = [];      // array of column ids in order
  let activeMetricId = null;  // current metric shown in graph

  // ---- Highlight State ----
  let highlight = { enabled: true, count: 4, slots: [] }; // slots = [columnId|null,...]

  // util
  const fmtMoney = n => n == null ? '—' : ('$' + Number(n).toLocaleString());
  const fmtNum   = n => n == null ? '—' : Number(n).toLocaleString();

  // Helpers
  const today = () => new Date();
  function fmtDate(d){
    const dd = String(d.getDate()).padStart(2,'0');
    const mm = String(d.getMonth()+1).padStart(2,'0');
    const yy = String(d.getFullYear()).slice(-2);
    return `${dd}/${mm}/${yy}`;
  }
  function dateRangeCaption(days){
    const end = new Date();
    const start = new Date(); start.setDate(end.getDate() - (days-1));
    const opt = {day:'2-digit', month:'short'};
    return `${start.toLocaleDateString(undefined,opt)} - ${end.toLocaleDateString(undefined,opt)}`;
  }
  function escapeHtml(s){return String(s).replace(/[&<>"']/g, m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}

  // ---- Mount / Open ----
  function mountEditor($pub){
    const $ed = $('#ma2-trackv2-editor');
    groupId = parseInt($ed.data('group'),10) || 0;

    // global controls
    $('#ma2-trackv2-cancel').off('click').on('click', () => {
      $ed.hide(); $pub.show(); $(document).trigger('ma2:trackv2:refresh');
    });
    $('#ma2-trackv2-save-template').off('click').on('click', saveTemplateMeta);

    // range
    $('#ma2-trackv2-range-ed').off('change').on('change', function(){
      rangeDays = parseInt(this.value,10)||30;
      renderTableShell();
      renderGraphHeader();
    });

    // + Add Column
    $('#ma2-add-col').off('click').on('click', function(e){ e.preventDefault(); openAddColModal(); });

    // pick template
    const pick = (_id)=> ajax('ma2_v2_update_template', {template_id:_id}).done(r=>{
      template = r?.data || null;
      columns  = (template?.columns||[]).slice();

      // --- init graph state from template.config or fallback ---
      const cfg = (template && template.config) ? template.config : {};
      graphMetrics = Array.isArray(cfg.graph_metrics) ? cfg.graph_metrics.slice() : (columns.map(c=>c.id).slice(0,4));
      activeMetricId = graphMetrics[0] || (columns[0] && columns[0].id) || null;

      renderAll();
    });

    const incoming = mountEditor._pendingTemplateId || null;
    mountEditor._pendingTemplateId = null;

    if (incoming) { pick(incoming); }
    else {
      ajax('ma2_v2_list_templates', {group_id: groupId}).done(res=>{
        const list = res?.data || [];
        const chosen = list.find(t=>t.status==='draft') || list[0] || null;
        if (chosen) pick(chosen.id);
        else { template = {id:0,name:'',status:'draft',columns:[]}; columns=[]; renderAll(); }
      });
    }

    $pub.hide(); $ed.show();
  }

  // ---- Render ----
  function renderAll(){
    renderGraphHeader();
    renderTableShell();
  }

  function renderTableShell(){
    $('#ma2-range-caption').text(dateRangeCaption(rangeDays));

    const $th = $('#ma2-th-row').empty().append('<th class="sticky first">Date</th>');
    columns.sort((a,b)=>(a.position||0)-(b.position||0)).forEach(c=>{
      $th.append(
        `<th data-id="${c.id}">
           <span class="drag" title="Drag to reorder">⋮⋮</span>
           <span class="ttl">${escapeHtml(c.label)}</span>
         </th>`
      );
    });

    const $rows = $('#ma2-rows').empty();
    const end = today();
    for (let i=rangeDays-1;i>=0;i--){
      const d = new Date(end); d.setDate(end.getDate()-i);
      const tr = $('<tr/>');
      tr.append(`<td class="sticky first">${fmtDate(d)}</td>`);
      columns.forEach(()=> tr.append('<td>–</td>'));
      $rows.append(tr);
    }

    const $tf = $('#ma2-trackv2-table-ed tfoot tr').empty().append('<th>Total</th>');
    columns.forEach(()=> $tf.append('<td>–</td>'));

    // drag reorder
    let dragging = null;
    $('#ma2-th-row').off('mousedown','.drag').on('mousedown','.drag', function(e){
      dragging = $(this).closest('th'); e.preventDefault();
    });
    $(document).off('mouseup.ma2th').on('mouseup.ma2th', function(){
      if (!dragging) return;
      const order = $('#ma2-th-row th[data-id]').map(function(){return parseInt($(this).data('id'),10)}).get();
      ajax('ma2_v2_reorder_columns', {template_id: template.id, order});
      dragging = null;
    });
    $('#ma2-th-row').off('mousemove').on('mousemove', function(e){
      if (!dragging) return;
      $('#ma2-th-row th[data-id]').each(function(){
        const $t = $(this);
        const mid = $t.offset().left + $t.outerWidth()/2;
        if (e.clientX < mid){ dragging.insertBefore($t); return false; }
      });
    });
  }

  // ==== GRAPH SECTION ====
  function renderGraphHeader(){
    const $menu = $('#ma2-metric-menu').empty();
    graphMetrics.forEach(id=>{
      const col = columns.find(c=>c.id===id);
      if (!col) return;
      $('<button/>').text(col.label).on('click', ()=>{
        activeMetricId = id;
        $('#ma2-metric-name').text(col.label);
        $menu.prop('hidden', true);
        updateGraphTotals();
        renderChart();
      }).appendTo($menu);
    });

    const activeCol = columns.find(c=>c.id===activeMetricId);
    $('#ma2-metric-name').text(activeCol ? activeCol.label : 'Metric');

    $('#ma2-metric-toggle').off('click').on('click', function(e){
      e.stopPropagation();
      $menu.prop('hidden', !$menu.prop('hidden'));
      const btnRect = this.getBoundingClientRect();
      $menu.css({left: btnRect.left + 'px', top: (btnRect.bottom + window.scrollY) + 'px', position:'absolute'});
    });
    $(document).off('click.ma2metric').on('click.ma2metric', ()=> $menu.prop('hidden', true));

    $('#ma2-graph-trigger').off('click').on('click', openMetricEditor);

    updateGraphTotals();
  }

  function updateGraphTotals(){
    $('#ma2-metric-total').text('—');
    $('#ma2-metric-prev').text('—');
  }

  function renderChart(){
    const el = document.getElementById('ma2-trackv2-chart-ed');
    if (!el) return;
    el.innerHTML = ''; // placeholder
  }

  function openMetricEditor(){
    const $ov = $('#ma2-graph-metrics-overlay');
    const $sel = $('#ma2-graph-selected').empty();
    const $avail = $('#ma2-graph-available').empty();

    graphMetrics.forEach(id=>{
      const col = columns.find(c=>c.id===id); if (!col) return;
      const li = $('<li/>').attr('data-id', id)
        .append($('<span class="remove">x</span>').on('click', function(){
          $(this).closest('li').remove();
        }))
        .append($('<span/>').text(col.label))
        .append($('<span class="drag">⋮⋮</span>'));
      $sel.append(li);
    });

    columns.filter(c=> !graphMetrics.includes(c.id)).forEach(c=>{
      const li = $('<li/>')
        .append($('<span/>').text(c.label))
        .append($('<button type="button">+</button>').on('click', function(){
          const chip = $('<li/>').attr('data-id', c.id)
            .append($('<span class="remove">x</span>').on('click', function(){ $(this).closest('li').remove(); }))
            .append($('<span/>').text(c.label))
            .append($('<span class="drag">⋮⋮</span>'));
          $sel.append(chip);
          $(this).prop('disabled', true);
        }));
      $avail.append(li);
    });

    let dragging = null;
    $sel.off('mousedown','.drag').on('mousedown','.drag', function(e){ dragging = $(this).closest('li'); e.preventDefault(); });
    $(document).off('mouseup.ma2gm').on('mouseup.ma2gm', ()=> dragging=null);
    $sel.off('mousemove').on('mousemove', function(e){
      if (!dragging) return;
      $('#ma2-graph-selected li').each(function(){
        const $t = $(this);
        if ($t[0] === dragging[0]) return;
        const mid = $t.offset().top + ($t.outerHeight()/2);
        if (e.clientY < mid){ dragging.insertBefore($t); return false; }
      });
    });

    $('#ma2-graph-metrics-cancel').off('click').on('click', ()=> $ov.prop('hidden', true));
    $('#ma2-graph-metrics-save').off('click').on('click', function(){
      const ordered = $('#ma2-graph-selected li').map(function(){ return parseInt($(this).data('id'),10); }).get();
      if (!ordered.length) return alert('Select at least one metric.');
      graphMetrics = ordered.slice();
      activeMetricId = graphMetrics[0];
      ajax('ma2_v2_update_template_config', {
        template_id: template.id,
        key: 'graph_metrics',
        value: JSON.stringify(graphMetrics)
      }).always(()=> {
        renderGraphHeader();
        $ov.prop('hidden', true);
      });
    });

    $ov.prop('hidden', false);
  }

  // ==== END GRAPH SECTION ====


  // ---- Add Column modal ----
  function openAddColModal(){
    const $ov = $('#ma2-col-overlay').prop('hidden', false);
    $('#ma2-col-name').val('');
    $('#ma2-col-type').val('');
    $('#ma2-col-format').val('');
    $('#ma2-calc-editor').empty();
    $('#ma2-col-calc-wrap').prop('hidden', true);

    const $sel = $('#ma2-calc-metric').empty().append('<option value="">Select Metric</option>');
    columns.forEach(c=> $sel.append(`<option value="${c.id}">${escapeHtml(c.label)}</option>`));

    $('#ma2-col-type').off('change').on('change', function(){
      $('#ma2-col-calc-wrap').prop('hidden', this.value !== 'calc');
    });

    $('.ma2-calc-btns [data-token]').off('click').on('click', function(){
      insertFormulaToken($(this).data('token'));
    });

    $('#ma2-calc-metric').off('change').on('change', function(){
      const id = parseInt(this.value,10);
      if (id){ insertFormulaToken(`col(${id})`); this.value=''; }
    });

    function close(){ $ov.prop('hidden', true); }
    $('#ma2-col-cancel').off('click').on('click', close);
    $ov.off('click').on('click', function(e){ if (e.target === this) close(); });
    $(document).off('keydown.ma2col').on('keydown.ma2col', function(e){ if (e.key === 'Escape') close(); });

    $('#ma2-col-save').off('click').on('click', function(){
      const name   = $('#ma2-col-name').val().trim();
      const typeUI = $('#ma2-col-type').val();
      const format = $('#ma2-col-format').val();
      if (!name || !typeUI || !format) return alert('Name, Type, and Format are required.');

      const payload = {
        col_key: 'col_'+Math.random().toString(36).slice(2,8),
        label: name,
        type:  (typeUI === 'calc') ? 'calculated' : 'number',
        highlighted: 0,
        config: { format }
      };

      if (typeUI === 'calc'){
        const expr = $('#ma2-calc-editor').text().trim();
        if (!expr) return alert('Enter a formula.');
        payload.config.calc = expr;
      }

      ajax('ma2_v2_add_column', {template_id: template.id, payload}).done(r=>{
        const col = r?.data; if (col){ columns.push(col); }
        close();
        renderTableShell();
      }).fail(()=> alert('Failed to add column.'));
    });
  }

  function insertFormulaToken(tok){
    const $ed = $('#ma2-calc-editor').focus();
    const sel = window.getSelection && window.getSelection();
    if (sel && sel.rangeCount){
      const r = sel.getRangeAt(0); r.collapse(false);
      r.insertNode(document.createTextNode((r.endOffset ? ' ' : '') + tok + ' '));
      sel.collapseToEnd();
    } else {
      const cur = $ed.text();
      $ed.text(cur ? `${cur} ${tok}` : String(tok));
    }
  }

  // ---- Highlight ----
  function ensureHighlightShape(h){
    const out = { enabled: true, count: 4, slots: [] , ...(h||{}) };
    if (!Number.isInteger(out.count) || out.count < 4 || out.count > 7) out.count = 4;
    const s = new Array(out.count).fill(null);
    (out.slots||[]).forEach((id,i)=>{ if (i < s.length) s[i] = id; });
    out.slots = s;
    return out;
  }
  function displayMetricValue(col){ return '–'; }

  function renderHighlight(){
    const $wrap = $('#ma2-hl-wrap');
    const $cards = $('#ma2-hl-cards').empty();
    if (!highlight.enabled){ $wrap.hide(); return; }
    $wrap.show();
    for (let i=0;i<highlight.count;i++){
      const colId = highlight.slots[i] || null;
      const col   = columns.find(c=>c.id === colId) || null;
      const name  = col ? col.label : 'N/A';
      const val   = col ? displayMetricValue(col) : '–';
      const $card = $(`
        <div class="ma2-hl-card" data-idx="${i}">
          <div class="name" role="button" tabindex="0">${escapeHtml(name)}</div>
          <div class="value">${escapeHtml(val)}</div>
        </div>`);
      $card.find('.name').on('click', function(e){
        e.stopPropagation();
        openHighlightPicker($card, i);
      });
      $('#ma2-hl-cards').attr('data-count', String(highlight.count));
      $cards.append($card);
    }
  }
  function openHighlightPicker($anchor, idx){
    closeAnyPicker();
    const $pop = $('<div class="ma2-hl-picker"></div>');
    columns.forEach(c=>{
      $('<div class="opt"/>').text(c.label).on('click', ()=>{
        highlight.slots[idx] = c.id;
        closeAnyPicker();
        renderHighlight();
      }).appendTo($pop);
    });
    $('body').append($pop);
    const off = $anchor.offset();
    $pop.css({ left: off.left, top: off.top + $anchor.outerHeight() + 6 }).attr('data-open','1');
    setTimeout(()=> $(document).on('click.ma2hlpick', closeAnyPicker), 0);
  }
  function closeAnyPicker(){
    $(document).off('click.ma2hlpick');
    $('.ma2-hl-picker').remove();
  }

// ---------- settings (kebab) ----------
function wireHighlightSettings(){
  const $btn   = $('#ma2-hl-trigger');
  const $menu  = $('#ma2-hl-menu');
  const $open  = $('#ma2-hl-open-settings');
  const $over  = $('#ma2-hl-overlay');

  $btn.off('click').on('click', (e)=>{
    e.stopPropagation();
    const open = !$menu.prop('hidden');
    if (open){ $menu.prop('hidden', true); $btn.attr('aria-expanded','false'); return; }
    $menu.prop('hidden', false); $btn.attr('aria-expanded','true');
  });
  $(document).on('click', ()=> $menu.prop('hidden', true));

  $open.off('click').on('click', ()=>{
    $menu.prop('hidden', true);
    $('#ma2-hl-enabled').prop('checked', !!highlight.enabled);
    $('#ma2-hl-count').val(String(highlight.count));
    $over.prop('hidden', false);
  });

  $('#ma2-hl-cancel').off('click').on('click', ()=> $over.prop('hidden', true));
  $('#ma2-hl-save').off('click').on('click', ()=>{
    highlight.enabled = $('#ma2-hl-enabled').is(':checked');
    highlight.count   = parseInt($('#ma2-hl-count').val(),10) || 4;
    highlight = ensureHighlightShape(highlight);
    $over.prop('hidden', true);
    renderHighlight();
  });

  // close on overlay click or Esc
  $over.off('click').on('click', function(e){
    if (e.target === this) $(this).prop('hidden', true);
  });
  $(document).off('keydown.ma2hl').on('keydown.ma2hl', e=>{
    if (e.key === 'Escape') $over.prop('hidden', true);
  });
}


// ---------- integrate with existing editor flow ----------
const _renderAllOld = renderAll;
renderAll = function(){
  _renderAllOld();
  // load highlight config from template if returned by API
  highlight = ensureHighlightShape(template?.highlight || highlight);
  renderHighlight();
  wireHighlightSettings();
};

// include highlight in save
const _saveTemplateMetaOld = saveTemplateMeta;
saveTemplateMeta = function(){
  const name = template?.name || 'Template';
  ajax('ma2_v2_update_template', {
    template_id: template.id,
    name,
    highlight_json: JSON.stringify(highlight) // server: persist and echo as template.highlight
  }).done(r=>{
    if (r?.data?.highlight) template.highlight = ensureHighlightShape(r.data.highlight);
    alert('Saved');
  });
};

  
  

  // ---- Save template meta (name only for now) ----
  function saveTemplateMeta(){
    const name = template?.name || 'Template';
    ajax('ma2_v2_update_template', {template_id: template.id, name}).done(()=> alert('Saved'));
  }

  // Public open from menu
  $(function(){
    const $pub = $('#ma2-trackv2-published');
    if (!$pub.length) return;
    $(document).on('ma2:trackv2:openEditor', (e, opts)=>{
      mountEditor._pendingTemplateId = opts && opts.template_id ? opts.template_id : null;
      mountEditor($pub);
    });
  });
})(jQuery);
