const API_BASE_URL = 'http://localhost:5000/api/v1/analytics';

// Globals to store discovery data and state
let allStores = [];
let allCustomers = [];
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
const modeSelectToggles = document.getElementById('mode-select-toggles'); 

// AI Insight DOM References
const aiInsightContentEl = document.getElementById('ai-insight-content');
const aiInsightSourcesEl = document.getElementById('ai-insight-sources');


// State Object to hold all current filters/selections
const state = {
    mode: 'org', // org, store, or customer
    selectedEntityId: 'ORG0000',
    selectedEntityName: 'Organization',
    param: 'totalAmount',
    period: 'daily',
    products: [], // SKUs of selected products
    currentDate: new Date(), // Used for period navigation
    modeSelectValue: 'combine', // Display Mode property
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
    // Initialize Lucide icons
    if (window.lucide) {
        lucide.createIcons();
    }
    fetchDiscoveryData();
}

async function fetchDiscoveryData() {
    try {
        const [storesRes, productsRes, customersRes] = await Promise.all([
            fetch(`${API_BASE_URL}/discovery/stores`),
            fetch(`${API_BASE_URL}/discovery/products`),
            fetch(`${API_BASE_URL}/discovery/users`)
        ]);
        allStores = await storesRes.json();
        allProducts = await productsRes.json();
        allCustomers = await customersRes.json();
        
        // Initialize state.products to ALL on first load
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
        
        // Fetch both chart data AND AI insights on initial load
        fetchAndRenderChart();

    } catch (error) {
        console.error('Error fetching discovery data:', error);
    }
}

// --- AI INSIGHT RENDERING LOGIC ---

/**
 * Renders the loading state in the AI insight card.
 */
function setAIInsightLoading() {
    aiInsightContentEl.innerHTML = `
        <div class="loading-message flex items-center justify-center space-x-2 text-gray-500 py-4">
            <svg class="animate-spin h-4 w-4 text-indigo-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span>Generating AI trend analysis...</span>
        </div>
    `;
    aiInsightSourcesEl.classList.add('hidden');
    aiInsightSourcesEl.innerHTML = '';
}

/**
 * Renders the AI insight content retrieved from the combined trend API response.
 */
function renderAIInsights(insightText) {
    if (insightText) {
        // Convert the sample's markdown-like text to HTML for better display
        // 1. Replace newlines followed by * with a line break and a bullet point
        let formattedText = insightText.replace(/\n\*/g, '<br>•');
        // 2. Handle the first line if it starts with *
        formattedText = formattedText.replace(/^\* /g, '• ');
        // 3. Convert remaining newlines to line breaks (preserving paragraph spacing)
        formattedText = formattedText.replace(/\n/g, '<br>'); 

        aiInsightContentEl.innerHTML = `<p class="leading-relaxed">${formattedText}</p>`;
        // Based on your sample, no sources key exists, so we keep sources hidden
        aiInsightSourcesEl.classList.add('hidden'); 
    } else {
        aiInsightContentEl.innerHTML = `<p class="text-yellow-600">No AI summary available for these parameters.</p>`;
        aiInsightSourcesEl.classList.add('hidden');
    }
}

// --- DYNAMIC UI UPDATES ---

function populateProductCheckboxes() {
    productList.innerHTML = '';
    const fragment = document.createDocumentFragment();
    const searchValue = productSearch.value.toLowerCase();
    
    const selectedSkus = new Set(state.products); 

    allProducts.filter(p => p.itemName.toLowerCase().includes(searchValue)).forEach(product => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        
        input.type = 'checkbox';
        input.name = 'product';
        input.value = product.sku;
        
        input.checked = selectedSkus.has(product.sku); 
        
        input.addEventListener('change', updateProductSelection);
        
        label.appendChild(input);
        label.appendChild(document.createTextNode(` ${product.itemName}`));
        
        fragment.appendChild(label);
    });

    productList.appendChild(fragment);
}

function updateProductSelection() {
    state.products = Array.from(productList.querySelectorAll('input[name="product"]:checked')).map(cb => cb.value);
    // Only call the main fetch function, which now handles both chart and AI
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
        dataList = allCustomers.map(c => ({ id: c.phone, name: c.name })); 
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
    state.products = allProducts.map(p => p.sku); 
    populateProductCheckboxes(); 
    updateProductSelection();
}

window.deselectAllProducts = function() {
    const checkboxes = productList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(checkbox => checkbox.checked = false);
    state.products = []; 
    populateProductCheckboxes(); 
    updateProductSelection();
}

function handleModeToggle(event) {
    if (event.target.tagName === 'BUTTON') {
        document.querySelector('#analytics-mode-toggles .active').classList.remove('active');
        event.target.classList.add('active');
        state.mode = event.target.dataset.mode;
        
        entitySearch.value = '';
        if (state.mode === 'org') {
            state.selectedEntityId = 'ORG0000';
            state.selectedEntityName = 'Organization';
        } else if (state.mode === 'store') {
            state.selectedEntityId = allStores[0]?.storeId || '';
            state.selectedEntityName = allStores[0]?.storeName || 'N/A';
            currentEntityIndex = 0;
        } else if (state.mode === 'customer') {
            state.selectedEntityId = allCustomers[0]?.phone || '';
            state.selectedEntityName = allCustomers[0]?.name || 'N/A';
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
        state.modeSelectValue = event.target.dataset.mode;
        fetchAndRenderChart();
    }
}

function handlePeriodToggle(event) {
    if (event.target.tagName === 'BUTTON' && event.target.closest('.period-toggles')) {
        document.querySelector('.period-toggles .active').classList.remove('active');
        event.target.classList.add('active');
        state.period = event.target.dataset.period;
        state.currentDate = new Date(); 
        fetchAndRenderChart();
    }
}

// --- ENTITY NAVIGATION (Forward/Backward Arrows) ---
window.navigateEntity = function(direction) {
    let list = [];
    if (state.mode === 'store') list = allStores;
    if (state.mode === 'customer') list = allCustomers;
    if (state.mode === 'org') return; 

    if (list.length === 0) return;

    currentEntityIndex = (currentEntityIndex + direction + list.length) % list.length;
    
    const newEntity = list[currentEntityIndex];
    if (state.mode === 'store') {
        state.selectedEntityId = newEntity.storeId;
        state.selectedEntityName = newEntity.storeName;
    } else if (state.mode === 'customer') {
        state.selectedEntityId = newEntity.phone;
        state.selectedEntityName = newEntity.name;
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

    state.currentDate = date; 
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
        mode: state.modeSelectValue, 
        date: state.currentDate.toISOString().split('T')[0]
    };

    const paramName = document.querySelector(`.param-toggles button[data-param="${state.param}"]`).textContent;
    
    // Update Chart Title with navigation and time context
    chartTitle.textContent = `${state.selectedEntityName} | Trend (${paramName}) | ${state.getPeriodLabel()}`;
    
    // Disable/Enable entity navigation based on mode
    document.getElementById('prev-entity-btn').style.visibility = state.mode === 'org' ? 'hidden' : 'visible';
    document.getElementById('next-entity-btn').style.visibility = state.mode === 'org' ? 'hidden' : 'visible';

    // Show AI loading state before the API call
    setAIInsightLoading(); 

    try {
        // --- Backend Call Enabled ---
        const response = await fetch(`${API_BASE_URL}/dashboard/trend`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
        });
        const data = await response.json();
        // ------------------------------------------
        
        renderChart(data);
        // NEW: Render insights using the key 'insightText' from the received data
        renderAIInsights(data.insightText); 
        
    } catch (error) {
        console.error('Error fetching chart data:', error);
        aiInsightContentEl.innerHTML = `<p style="color: red;">❌ Error: Could not retrieve chart data or AI analysis.</p>`;
    }
}

function renderChart(data) {
    const ctx = document.getElementById('myChart').getContext('2d');

    if (myChart) {
        myChart.destroy();
    }
    
    let readableLabels = data.labels;
    const activePeriod = state.period;

    if (activePeriod === 'weekly') {
        const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        readableLabels = data.labels.map(dayNum => days[dayNum % 7]); 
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
    modeSelectToggles.addEventListener('click', handleDisplayModeToggle);
    
    // Search input (for suggestion selection)
    entitySearch.addEventListener('change', (event) => {
        const selectedOption = Array.from(entitySuggestions.options).find(opt => opt.value === event.target.value);
        if (selectedOption) {
            state.selectedEntityId = selectedOption.dataset.id;
            state.selectedEntityName = selectedOption.value;
            // Only call the main fetch function, which now handles both chart and AI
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
