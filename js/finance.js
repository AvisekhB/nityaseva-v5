import { requireAuth, signOut } from './auth.js';
import { callApi } from './dataService.js';

let activeInvoiceId = null;

async function init() {
  const profile = await requireAuth('finance');
  if (!profile) return;

  document.getElementById('btn-logout').onclick = signOut;
  await loadFinanceDashboard();

  document.getElementById('invoice-form').onsubmit = async (e) => {
    e.preventDefault();
    await callApi('createInvoice', {
      seniorId: document.getElementById('inv-senior').value,
      amount: document.getElementById('inv-amount').value,
      dueDate: document.getElementById('inv-due').value
    });
    alert('Invoice Created!');
    loadFinanceDashboard();
  };

  document.getElementById('mp-confirm-btn').onclick = async () => {
    const method = document.getElementById('mp-method').value;
    const reference = document.getElementById('mp-reference').value.trim();
    const paidBy = document.getElementById('mp-paidby').value.trim();

    try {
      await callApi('updateInvoiceStatus', {
        invoiceId: activeInvoiceId,
        status: 'PAID',
        paymentMethod: method,
        paymentReference: reference,
        paidBy: paidBy
      });
      document.getElementById('mark-paid-modal').classList.add('hidden');
      alert('✅ Payment recorded successfully!');
      loadFinanceDashboard();
    } catch (err) {
      alert('Error: ' + err.message);
    }
  };

  document.getElementById('mp-cancel-btn').onclick = () => {
    document.getElementById('mark-paid-modal').classList.add('hidden');
  };
}

async function loadFinanceDashboard() {
  const data = await callApi('getFinancialSummary');
  document.getElementById('rev-total').textContent = `₹${data.totalRevenue}`;
  document.getElementById('rev-pending').textContent = data.pendingInvoices.length;

  const tbody = document.querySelector('#invoice-table tbody');
  tbody.innerHTML = data.pendingInvoices.map(i => `
    <tr>
      <td>${i.invoice_id}</td>
      <td>${i.senior_id}</td>
      <td>₹${i.amount}</td>
      <td>${i.due_date}</td>
      <td><button onclick="window.openMarkPaid('${i.invoice_id}')">Mark Paid</button></td>
    </tr>
  `).join('');
}

window.openMarkPaid = (invoiceId) => {
  activeInvoiceId = invoiceId;
  document.getElementById('mark-paid-modal').classList.remove('hidden');
};

init();
