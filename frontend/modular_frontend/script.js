const API_BASE_URL = 'http://localhost:5000/api/v1/analytics';

// Globals to store discovery data
let allStores = [];
let allProducts = [];
let myChart = null;

const storeSelect = document.getElementById('store-select');
const paramSelect = document.getElementById('param-select');
const periodToggles = document.querySelector('.period-toggles');
const modal = document.getElementById('filter-modal');
const productList = document.getElementById('product-list');
const modeSelect = document.getElementById('mode-select');
const chartTitle = document.getElementById('chart-title');
const sidebar = document.getElementById('sidebar'); // New element reference

// Sidebar Toggle Function
window.toggleSidebar = function() {
    sidebar.classList.toggle('collapsed');
}

// Initial Data Fetch
async function fetchDiscoveryData() {
    try {
        const [storesRes, productsRes] = await Promise.all([
            fetch(`${API_BASE_URL}/discovery/stores`),
            fetch(`${API_BASE_URL}/discovery/products`)
        ]);
        allStores = await storesRes.json();
        allProducts = await productsRes.json();
        
        populateDropdowns();
        setupEventListeners();
        fetchAndRenderChart();

    } catch (error) {
        console.error('Error fetching discovery data:', error);
    }
}

function populateDropdowns() {
    // Populate Store Dropdown
    storeSelect.innerHTML = `<option value="ORG0000">Organization</option>`;
    allStores.forEach(store => {
        const option = document.createElement('option');
        option.value = store.storeId;
        option.textContent = store.storeName;
        storeSelect.appendChild(option);
    });
}

function populateProductCheckboxes() {
    productList.innerHTML = '';
    const fragment = document.createDocumentFragment();

    allProducts.forEach(product => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        
        input.type = 'checkbox';
        input.name = 'product';
        input.value = product.sku;
        // Keep checkboxes checked by default or based on previous state if you want persistence
        input.checked = true; 
        
        label.appendChild(input);
        label.appendChild(document.createTextNode(` ${product.itemName}`));
        
        fragment.appendChild(label);
    });

    productList.appendChild(fragment);
}

async function fetchAndRenderChart() {
    const storeId = storeSelect.value;
    const period = document.querySelector('.period-toggles button.active').dataset.period;
    const param = paramSelect.value;
    const mode = modeSelect.value;
    
    // Ensure productList is populated before querying for checked products
    if (productList.children.length === 0) {
        populateProductCheckboxes();
    }
    const selectedProducts = Array.from(productList.querySelectorAll('input[name="product"]:checked')).map(cb => cb.value);

    const requestBody = {
        store_id: storeId,
        period: period,
        graph_param: param,
        filters: {
            products: selectedProducts
        },
        mode: mode
    };

    const paramName = paramSelect.options[paramSelect.selectedIndex].text;
    const periodName = document.querySelector('.period-toggles button.active').textContent;
    const storeName = storeSelect.options[storeSelect.selectedIndex].text;
    chartTitle.textContent = `${paramName} Trend for ${storeName} (${periodName})`;

    try {
        const response = await fetch(`${API_BASE_URL}/dashboard/trend`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
        });
        const data = await response.json();
        renderChart(data);
    } catch (error) {
        console.error('Error fetching chart data:', error);
    }
}

function renderChart(data) {
    const ctx = document.getElementById('myChart').getContext('2d');

    if (myChart) {
        myChart.destroy();
    }
    
    const activePeriod = document.querySelector('.period-toggles button.active').dataset.period;
    let readableLabels = data.labels;

    if (activePeriod === 'weekly') {
        const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        readableLabels = data.labels.map(dayNum => days[dayNum - 1]); 
    } else if (activePeriod === 'yearly') {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        readableLabels = data.labels.map(monthNum => months[monthNum - 1]);
    }

    const chartDatasets = data.datasets.map(dataset => {
        return {
            label: dataset.label,
            data: dataset.data,
            borderColor: getRandomColor(),
            tension: 0.3,
            fill: false,
            pointStyle: 'circle',
            pointRadius: 5,
            pointHoverRadius: 7
        };
    });

    myChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: readableLabels,
            datasets: chartDatasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: { beginAtZero: true, title: { display: true, text: 'Amount/Count' } },
                x: { title: { display: true, text: 'Time Period' } }
            },
            plugins: {
                legend: { position: 'top' },
                tooltip: { mode: 'index', intersect: false }
            }
        }
    });
}

function setupEventListeners() {
    // Event listeners for main controls
    storeSelect.addEventListener('change', fetchAndRenderChart);
    paramSelect.addEventListener('change', fetchAndRenderChart);
    periodToggles.addEventListener('click', (event) => {
        if (event.target.tagName === 'BUTTON') {
            document.querySelector('.period-toggles .active').classList.remove('active');
            event.target.classList.add('active');
            fetchAndRenderChart();
        }
    });
}

// Global function to show/hide the modal
window.toggleModal = function() {
    if (modal.style.display === 'flex') {
        modal.style.display = 'none';
    } else {
        // Populate checkboxes ONLY when opening the modal
        populateProductCheckboxes();
        modal.style.display = 'flex';
    }
}

// Global function to apply filters and close the modal
window.applyFilters = function() {
    fetchAndRenderChart();
    toggleModal();
}

function getRandomColor() {
    const r = Math.floor(Math.random() * 255);
    const g = Math.floor(Math.random() * 255);
    const b = Math.floor(Math.random() * 255);
    return `rgb(${r}, ${g}, ${b})`;
}

// Global functions for Select All / Deselect All
window.selectAllProducts = function() {
    const checkboxes = productList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(checkbox => checkbox.checked = true);
}

window.deselectAllProducts = function() {
    const checkboxes = productList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(checkbox => checkbox.checked = false);
}

// Initial script execution on page load
document.addEventListener('DOMContentLoaded', fetchDiscoveryData);