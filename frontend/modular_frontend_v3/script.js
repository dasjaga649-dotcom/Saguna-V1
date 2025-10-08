const API_BASE_URL = 'http://localhost:5000/api/v1/analytics';

// Globals to store discovery data and state
let allStores = [];
let allCustomers = []; // Placeholder for future customer list
let allProducts = [];
let myChart = null;

let currentEntityIndex = 0; // Tracks the currently displayed entity (Store/Org/Customer)

// DOM References
const entitySearch = document.getElementById('entity-search');
const entitySuggestions = document.getElementById('entity-suggestions');
const chartTitle = document.getElementById('chart-title');
const sidebar = document.getElementById('sidebar');

const analyticsModeToggles = document.getElementById('analytics-mode-toggles');
const paramToggles = document.querySelector('.param-toggles');
const periodToggles = document.querySelector('.period-toggles');
const productSearch = document.getElementById('product-search');
const productList = document.getElementById('product-list');
// REMOVED: const modeSelect = document.getElementById('mode-select'); // No longer a select dropdown

// State Object to hold all current filters/selections
const state = {
    mode: 'org', // org, store, or customer
    selectedEntityId: 'ORG0000',
    selectedEntityName: 'Organization',
    param: 'totalAmount',
    period: 'daily',
    products: [], // SKUs of selected products
    currentDate: new Date(), // Used for period navigation
    modeSelectValue: 'combine', // ADDED: New state property for the Display Mode toggle
    getPeriodLabel: () => {
        const date = state.currentDate;
        if (state.period === 'daily') return date.toLocaleDateString();
        if (state.period === 'weekly') return `Week of ${date.toLocaleDateString()}`;
        if (state.period === 'monthly') return date.toLocaleString('default', { month: 'long', year: 'numeric' });
        if (state.period === 'yearly') return date.getFullYear();
        return '';
    }
};

// --- INITIALIZATION & DATA FETCH ---

window.onload = function() {
    fetchDiscoveryData();
}

async function fetchDiscoveryData() {
    try {
        const [storesRes, productsRes] = await Promise.all([
            fetch(`${API_BASE_URL}/discovery/stores`),
            fetch(`${API_BASE_URL}/discovery/products`)
        ]);
        allStores = await storesRes.json();
        allProducts = await productsRes.json();
        allCustomers = [{ customerId: 'CUST001', customerName: 'Placeholder Customer 1' }, { customerId: 'CUST002', customerName: 'Placeholder Customer 2' }]; // Dummy customer data
        
        // **FIX**: Initialize state.products to ALL on first load here, before fetching the chart.
        if (allProducts.length > 0) {
            state.products = allProducts.map(p => p.sku);
        }

        // Initial setup
        populateProductCheckboxes();
        setupEventListeners();
        updateEntitySearchList();
        
        // Set initial entity for Org Mode
        state.selectedEntityId = 'ORG0000';
        state.selectedEntityName = 'Organization';
        
        fetchAndRenderChart();

    } catch (error) {
        console.error('Error fetching discovery data:', error);
    }
}

// --- DYNAMIC UI UPDATES ---

function populateProductCheckboxes() {
    productList.innerHTML = '';
    const fragment = document.createDocumentFragment();
    const searchValue = productSearch.value.toLowerCase();
    
    // NOTE: Keep a temporary set of currently selected SKUs for reference
    const selectedSkus = new Set(state.products); 

    allProducts.filter(p => p.itemName.toLowerCase().includes(searchValue)).forEach(product => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        
        input.type = 'checkbox';
        input.name = 'product';
        input.value = product.sku;
        
        // FIX: Checkboxes are ONLY checked if their SKU is in the state.products set.
        input.checked = selectedSkus.has(product.sku); 
        
        input.addEventListener('change', updateProductSelection);
        
        label.appendChild(input);
        label.appendChild(document.createTextNode(` ${product.itemName}`));
        
        fragment.appendChild(label);
    });

    productList.appendChild(fragment);
}

function updateProductSelection() {
    // This function automatically calls fetchAndRenderChart, which is correct.
    state.products = Array.from(productList.querySelectorAll('input[name="product"]:checked')).map(cb => cb.value);
    fetchAndRenderChart();
}


function updateEntitySearchList() {
    entitySuggestions.innerHTML = '';
    let dataList = [];
    
    if (state.mode === 'org') {
        dataList = [{ id: 'ORG0000', name: 'Organization' }];
    } else if (state.mode === 'store') {
        dataList = allStores.map(s => ({ id: s.storeId, name: s.storeName }));
    } else if (state.mode === 'customer') {
        dataList = allCustomers.map(c => ({ id: c.customerId, name: c.customerName }));
    }
    
    dataList.forEach(item => {
        const option = document.createElement('option');
        option.value = item.name;
        option.dataset.id = item.id;
        entitySuggestions.appendChild(option);
    });
}

// --- NAVIGATION & Toggling LOGIC ---

window.toggleSidebar = function() {
    sidebar.classList.toggle('collapsed');
}

window.selectAllProducts = function() {
    const checkboxes = productList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(checkbox => checkbox.checked = true);
    // Update the state array immediately
    state.products = allProducts.map(p => p.sku); 
    // Re-populate to show all checked (in case of filter search)
    populateProductCheckboxes(); 
    updateProductSelection();
}

window.deselectAllProducts = function() {
    const checkboxes = productList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(checkbox => checkbox.checked = false);
    // Update the state array immediately
    state.products = []; 
    // Re-populate to show none checked (in case of filter search)
    populateProductCheckboxes(); 
    updateProductSelection();
}

function handleModeToggle(event) {
    if (event.target.tagName === 'BUTTON') {
        document.querySelector('#analytics-mode-toggles .active').classList.remove('active');
        event.target.classList.add('active');
        state.mode = event.target.dataset.mode;
        
        // Reset entity/search and update list
        entitySearch.value = '';
        if (state.mode === 'org') {
            state.selectedEntityId = 'ORG0000';
            state.selectedEntityName = 'Organization';
        } else if (state.mode === 'store') {
            state.selectedEntityId = allStores[0]?.storeId || '';
            state.selectedEntityName = allStores[0]?.storeName || 'N/A';
            currentEntityIndex = 0;
        } else if (state.mode === 'customer') {
            state.selectedEntityId = allCustomers[0]?.customerId || '';
            state.selectedEntityName = allCustomers[0]?.customerName || 'N/A';
            currentEntityIndex = 0;
        }

        updateEntitySearchList();
        fetchAndRenderChart();
    }
}

function handleParamToggle(event) {
    if (event.target.tagName === 'BUTTON') {
        document.querySelector('.param-toggles .active').classList.remove('active');
        event.target.classList.add('active');
        state.param = event.target.dataset.param;
        fetchAndRenderChart();
    }
}

function handleDisplayModeToggle(event) {
    if (event.target.tagName === 'BUTTON') {
        document.querySelector('#mode-select-toggles .active').classList.remove('active');
        event.target.classList.add('active');
        // Update the state based on the new button's data-mode
        state.modeSelectValue = event.target.dataset.mode;
        fetchAndRenderChart();
    }
}

function handlePeriodToggle(event) {
    if (event.target.tagName === 'BUTTON' && event.target.closest('.period-toggles')) {
        document.querySelector('.period-toggles .active').classList.remove('active');
        event.target.classList.add('active');
        state.period = event.target.dataset.period;
        // Reset date to today/this week/this month/this year when period changes
        state.currentDate = new Date(); 
        fetchAndRenderChart();
    }
}

// --- ENTITY NAVIGATION (Forward/Backward Arrows) ---
window.navigateEntity = function(direction) {
    let list = [];
    if (state.mode === 'store') list = allStores;
    if (state.mode === 'customer') list = allCustomers;
    if (state.mode === 'org') return; // Org has no navigation

    if (list.length === 0) return;

    currentEntityIndex = (currentEntityIndex + direction + list.length) % list.length;
    
    const newEntity = list[currentEntityIndex];
    if (state.mode === 'store') {
        state.selectedEntityId = newEntity.storeId;
        state.selectedEntityName = newEntity.storeName;
    } else if (state.mode === 'customer') {
        state.selectedEntityId = newEntity.customerId;
        state.selectedEntityName = newEntity.customerName;
    }

    fetchAndRenderChart();
}


// --- TIME PERIOD NAVIGATION (Forward/Backward Arrows) ---
window.navigatePeriod = function(direction) {
    const date = state.currentDate;

    if (state.period === 'daily') {
        date.setDate(date.getDate() + direction);
    } else if (state.period === 'weekly') {
        date.setDate(date.getDate() + (direction * 7));
    } else if (state.period === 'monthly') {
        date.setMonth(date.getMonth() + direction);
    } else if (state.period === 'yearly') {
        date.setFullYear(date.getFullYear() + direction);
    }

    state.currentDate = date; // Update the state
    fetchAndRenderChart();
}

// --- CHART DATA FETCH & RENDER ---

async function fetchAndRenderChart() {
    const requestBody = {
        entity_id: state.selectedEntityId,
        entity_type: state.mode,
        period: state.period,
        graph_param: state.param,
        filters: {
            products: state.products
        },
        // **FIX**: Use the new state variable for the display mode
        mode: state.modeSelectValue, 
        // **FIX**: Use the correct state variable for the date
        date: state.currentDate.toISOString().split('T')[0]
    };

    const paramName = document.querySelector(`.param-toggles button[data-param="${state.param}"]`).textContent;
    const periodName = document.querySelector(`.period-toggles button[data-period="${state.period}"]`).textContent;
    
    // Update Chart Title with navigation and time context
    chartTitle.textContent = `${state.selectedEntityName} Trend (${paramName}) | ${state.getPeriodLabel()}`;
    
    // Disable/Enable entity navigation based on mode
    document.getElementById('prev-entity-btn').style.visibility = state.mode === 'org' ? 'hidden' : 'visible';
    document.getElementById('next-entity-btn').style.visibility = state.mode === 'org' ? 'hidden' : 'visible';


    try {
        // --- Backend Call (Simulated for now) ---
        // const response = await fetch(`${API_BASE_URL}/dashboard/trend`, {
        //     method: 'POST',
        //     headers: { 'Content-Type': 'application/json' },
        //     body: JSON.stringify(requestBody),
        // });
        // const data = await response.json();
        // ------------------------------------------

        // Dummy Data for demonstration until backend is ready
        const data = generateDummyChartData(state);
        
        renderChart(data);
    } catch (error) {
        console.error('Error fetching chart data:', error);
    }
}

function renderChart(data) {
    // Chart rendering logic remains the same (mostly)
    const ctx = document.getElementById('myChart').getContext('2d');

    if (myChart) {
        myChart.destroy();
    }
    
    // Re-use the existing logic for human-readable labels
    let readableLabels = data.labels;
    const activePeriod = state.period;

    if (activePeriod === 'weekly') {
        const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        // Assume data labels are 1-7 for day numbers
        readableLabels = data.labels.map(dayNum => days[dayNum % 7]); 
    } else if (activePeriod === 'yearly') {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        // Assume data labels are 1-12 for month numbers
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
                y: { beginAtZero: true, title: { display: true, text: state.param.toUpperCase() } },
                x: { title: { display: true, text: 'Time' } }
            },
            plugins: {
                legend: { position: 'top' },
                tooltip: { mode: 'index', intersect: false }
            }
        }
    });
}

// --- UTILITY FUNCTIONS ---

function setupEventListeners() {
    // Main mode/param/period toggles
    analyticsModeToggles.addEventListener('click', handleModeToggle);
    paramToggles.addEventListener('click', handleParamToggle);
    periodToggles.addEventListener('click', handlePeriodToggle);
    // Display Mode Toggle Listener (NEW)
    const modeSelectToggles = document.getElementById('mode-select-toggles');
    modeSelectToggles.addEventListener('click', handleDisplayModeToggle);
    
    // Search input (for suggestion selection)
    entitySearch.addEventListener('change', (event) => {
        const selectedOption = Array.from(entitySuggestions.options).find(opt => opt.value === event.target.value);
        if (selectedOption) {
            state.selectedEntityId = selectedOption.dataset.id;
            state.selectedEntityName = selectedOption.value;
            fetchAndRenderChart();
        }
    });
    
    // Filter Search Box
    productSearch.addEventListener('input', populateProductCheckboxes);

}

function getRandomColor() {
    const r = Math.floor(Math.random() * 200) + 50;
    const g = Math.floor(Math.random() * 200) + 50;
    const b = Math.floor(Math.random() * 200) + 50;
    return `rgb(${r}, ${g}, ${b})`;
}

// Dummy data function for testing UI interaction
function generateDummyChartData(state) {
    const labels = state.period === 'daily' ? [8, 9, 10, 11, 12, 13, 14, 15, 16] : 
                   state.period === 'weekly' ? [1, 2, 3, 4, 5, 6, 7] :
                   state.period === 'monthly' ? [1, 5, 10, 15, 20, 25, 30] :
                   [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    
    const baseValue = state.param === 'totalAmount' ? 5000 : state.param === 'profit' ? 1000 : 50;
    const itemLabel = state.param === 'totalAmount' ? 'Turnover' : state.param === 'profit' ? 'Profit' : 'Quantity';
    
    let datasets = [];

    // **FIX**: Use state.modeSelectValue instead of the old modeSelect.value
    if (state.modeSelectValue === 'combine' || state.products.length < 2) {
        // Combined (Total) Dataset
        datasets.push({
            label: `${itemLabel} (${state.selectedEntityName})`,
            data: labels.map(() => Math.floor(baseValue + Math.random() * baseValue)),
        });
    } else {
        // Comparative Datasets (for top 3 selected products)
        state.products.slice(0, 3).forEach((sku, index) => {
             const productName = allProducts.find(p => p.sku === sku)?.itemName || `Product ${index + 1}`;
            datasets.push({
                label: productName,
                data: labels.map(() => Math.floor(baseValue * (0.3 + Math.random() * 0.7))),
            });
        });
    }
    
    return { labels, datasets };
}