require('dotenv').config();
const express = require('express');
const { MongoClient } = require('mongodb');
const cors = require('cors');
const fetch = require('node-fetch');

const app = express();
app.use(express.json()); 
app.use(cors()); // allows all origins

const PORT = process.env.PORT || 5000;

// 🛠️ Configuration
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/analytics_db'; 
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || ""; 
const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${GEMINI_API_KEY}`;

// Define collection names
const INVOICES_COLLECTION = 'invoices';
const CATALOGUE_COLLECTION = 'catalogues';
const STORES_COLLECTION = 'stores';
// USERS_COLLECTION is technically not used in the current setup but kept for context

// Initialize MongoDB Client
const client = new MongoClient(MONGO_URI);


// --- CONFIGURATION & MIDDLEWARE ---

// ** LOGGING MIDDLEWARE **
app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
        const duration = Date.now() - start;
        console.log(
            `[LOG] ${new Date().toISOString()} | ${req.method} ${req.originalUrl} | Status: ${res.statusCode} | Time: ${duration}ms`
        );
    });
    next();
});

// --- REAL DATABASE CONNECTION AND HELPER FUNCTIONS ---

async function connectToDb() {
    try {
        console.log('[DB] Attempting to connect to MongoDB...');
        await client.connect();
        console.log('[DB] Successfully connected to MongoDB! 🥳');
    } catch (err) {
        console.error('[FATAL ERROR] Could not connect to MongoDB', err);
        process.exit(1);
    }
}

// Helper function to get date ranges
const getDateRange = (period) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let startDate;
    switch (period) {
        case 'daily':
            startDate = new Date(today);
            break;
        case 'weekly':
            // start of the week (Sunday)
            startDate = new Date(today.setDate(today.getDate() - today.getDay()));
            break;
        case 'monthly':
            startDate = new Date(today.getFullYear(), today.getMonth(), 1);
            break;
        case 'yearly':
            startDate = new Date(today.getFullYear(), 0, 1);
            break;
        default: // to_date (all time)
            startDate = new Date(0); // Epoch
    }
    const endDate = new Date();
    return { startDate, endDate };
};

// Helper to generate a full range of hours, days, or months
const generateDateRange = (period, endDate) => {
    let labels = [];
    if (period === 'daily') {
        for (let i = 0; i < 24; i++) {
            labels.push(i);
        }
    } else if (period === 'weekly') {
        // Monday=1, Sunday=7. Generating 1 to 7 labels.
        for (let i = 1; i <= 7; i++) {
            labels.push(i);
        }
    } else if (period === 'monthly') {
        for (let i = 1; i <= new Date(endDate.getFullYear(), endDate.getMonth() + 1, 0).getDate(); i++) {
            labels.push(i);
        }
    } else if (period === 'yearly') {
        for (let i = 1; i <= 12; i++) {
            labels.push(i);
        }
    }
    return labels;
};

// Helper function to get MongoDB aggregation group ID
const getGroupId = (period) => {
    switch (period) {
        case 'daily': return { $hour: '$dateTime' };
        case 'weekly': return { $dayOfWeek: '$dateTime' };
        case 'monthly': return { $dayOfMonth: '$dateTime' };
        case 'yearly': return { $month: '$dateTime' };
        default: return { $year: '$dateTime' };
    }
};

// Helper function to get product names for the legend
const getProductNames = async (db, skus) => {
    const products = await db.collection(CATALOGUE_COLLECTION).find(
        { sku: { $in: skus } },
        { projection: { itemName: 1, sku: 1 } }
    ).toArray();
    return products.reduce((acc, p) => {
        acc[p.sku] = p.itemName;
        return acc;
    }, {});
};

/**
 * AI ANALYSIS FUNCTION (Blocking/Synchronous)
 * Runs the Gemini API call and RETURNS the text result or throws an error.
 */
async function getInsightsFromGemini(period, graphParam, labels, datasets, entityName, mode) {
    if (!GEMINI_API_KEY) {
        // Return a mock result if key is missing, but log the error.
        console.error('[GEMINI] Insight generation skipped: GEMINI_API_KEY is not set.');
        return "Insight generation skipped: API key missing on server.";
    }

    console.log(`[GEMINI] Starting analysis for Entity: ${entityName} | Mode: ${mode}`);

    const dataSummary = {
        entity: entityName,
        time_period: period,
        metric: graphParam,
        labels: labels,
        trends: datasets.map(d => ({
            label: d.label,
            data: d.data
        }))
    };
    
    let userQuery = `Analyze the following time-series data for the entity "${entityName}". 
    The metrics are aggregated by '${period}' for the parameter '${graphParam}'.`;
    
    if (mode === 'combine') {
        userQuery += ` This data represents the combined metric across all filtered products.`;
    } else if (mode === 'compare') {
        userQuery += ` This data compares multiple products (datasets) against each other. Focus your analysis on product performance comparison, identifying leaders and laggards.`;
    }
    
    userQuery += `
    Note:
    - periods available are daily (today's hours 0-23), weekly (this week's days 1-7), monthly (this month's days 1-31), yearly (this year's months 1-12).
    - currency is in INR.
    - current date/time is ${new Date().toISOString()}.
    
    Provide a three-point executive summary (using bullet points) that highlights:
    1. The most significant trend (e.g., continuous growth, sharp decline, cyclicality).
    2. Any major anomalies (peaks or dips) and the label/time unit where they occurred.
    3. One actionable business insight or recommendation based on the data.
    
    Data to analyze (JSON format): ${JSON.stringify(dataSummary)}`;

    const systemPrompt = "You are a world-class Retail Analytics Expert. Your response must be an executive summary of three focused bullet points based exclusively on the provided data. Do not include any introductory or concluding remarks (like 'Here is the summary...').";

    const payload = {
        contents: [{ parts: [{ text: userQuery }] }],
        systemInstruction: { parts: [{ text: systemPrompt }] },
    };

    try {
        const response = await fetch(GEMINI_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const result = await response.json();
        const text = result.candidates?.[0]?.content?.parts?.[0]?.text;
        
        if (!text) {
            throw new Error("Gemini API returned an invalid or empty response.");
        }
        
        console.log(`[GEMINI] Analysis complete.`);
        return text.trim();

    } catch (error) {
        console.error(`[ERROR] Gemini API call failed:`, error.message);
        // Re-throw the error so the calling function can return a 500 response
        throw new Error(`Insight generation failed: ${error.message}`);
    }
}


// --- API ENDPOINTS ---

const analyticsRouter = express.Router();

// --- DISCOVERY ENDPOINTS (Remain the same) ---

analyticsRouter.get('/discovery/stores', async (req, res) => {
    console.log('[API] Fetching store discovery data.');
    try {
        const db = client.db();
        const stores = await db.collection(STORES_COLLECTION)
            .find({}, { projection: { storeId: 1, storeName: 1, _id: 0 } })
            .toArray();
        res.json(stores);
    } catch (err) {
        console.error('[ERROR] Failed to fetch stores:', err);
        res.status(500).json({ error: 'Internal server error fetching stores' });
    }
});

analyticsRouter.get('/discovery/products', async (req, res) => {
    console.log('[API] Fetching product discovery data from Catalogues.');
    try {
        const db = client.db();
        const products = await db.collection(CATALOGUE_COLLECTION)
            .find({}, { projection: { sku: 1, itemName: 1, _id: 0 } })
            .toArray();
        res.json(products);
    } catch (err) {
        console.error('[ERROR] Failed to fetch products:', err);
        res.status(500).json({ error: 'Internal server error fetching products' });
    }
});

analyticsRouter.get('/discovery/users', async (req, res) => {
    console.log('[API] Fetching unique customer data from Invoices collection, keyed by phone.');
    try {
        const db = client.db();
        
        const customerPipeline = [
            { $match: { "customerDetails.phone": { $exists: true, $ne: null, $ne: "" } } },
            {
                $group: {
                    _id: "$customerDetails.phone",
                    uniqueNames: { 
                        $addToSet: { 
                            $cond: [
                                { $and: [{ $ne: ["$customerDetails.name", null] }, { $ne: ["$customerDetails.name", ""] }] }, 
                                "$customerDetails.name", 
                                "$$REMOVE"
                            ] 
                        } 
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    phone: "$_id",
                    name: {
                        $cond: [
                            { $gt: [{ $size: "$uniqueNames" }, 0] },
                            { $arrayElemAt: ["$uniqueNames", 0] },
                            null
                        ]
                    }
                }
            }
        ];

        const users = await db.collection(INVOICES_COLLECTION).aggregate(customerPipeline).toArray();
        res.json(users);

    } catch (error) {
        const errorMessage = 'Failed to fetch customer data from Invoices.';
        console.error(`[ERROR] Discovery users failed: ${errorMessage} | Details: ${error.message}`);
        res.status(500).json({ error: errorMessage });
    }
});

// ----------------------------------------------------------------------
// --- ENDPOINT 1 (FAST): GET CHART DATA ONLY ---
// ----------------------------------------------------------------------

/**
 * POST /api/v1/analytics/dashboard/trend
 * Endpoint for chart data aggregation (FAST RESPONSE).
 * Returns chart labels and datasets.
 */
analyticsRouter.post('/dashboard/trend', async (req, res) => {
    const { entity_id, entity_type, period, graph_param, filters, mode } = req.body;
    
    if (!entity_id || !period || !graph_param || !mode) {
        return res.status(400).json({ error: 'Missing required parameters: entity_id, period, graph_param, and mode are mandatory.' });
    }

    console.log(`[DATA] Aggregating data for Entity (${entity_id}) | Param: ${graph_param} | Period: ${period} | Mode: ${mode}`);

    try {
        const db = client.db();
        const { startDate, endDate } = getDateRange(period);
        const fullLabels = generateDateRange(period, endDate);
        
        let finalResponse = {
            chartType: 'line',
            labels: fullLabels,
            datasets: [],
        };

        const matchStage = {
            dateTime: { $gte: startDate, $lte: endDate }
        };

        if (entity_id && entity_id !== 'ORG0000') {
            if (entity_type === 'store') {
                matchStage.storeId = entity_id;
            } else if (entity_type === 'customer') {
                matchStage['customerDetails.phone'] = entity_id;
            }
        }

        const unwindStage = { $unwind: '$items' };
        
        if (filters && filters.products && filters.products.length > 0) {
            matchStage['items.sku'] = { $in: filters.products };
        }
        
        const addFieldsStage = {
            $addFields: {
                'items.profit': {
                    $subtract: [
                        '$items.totalAmount',
                        { $subtract: [{ $multiply: ['$items.pricePerUnit', '$items.quantity'] }, '$items.discount'] } 
                    ]
                }
            }
        };

        let pipeline = [
            unwindStage,
            addFieldsStage,
            { $match: matchStage }
        ];

        if (mode === 'combine') {
            const groupId = getGroupId(period);
            pipeline.push(
                { $group: { _id: groupId, value: { $sum: `$items.${graph_param}` } } },
                { $sort: { '_id': 1 } }
            );

            const results = await db.collection(INVOICES_COLLECTION).aggregate(pipeline).toArray();

            const dataMap = results.reduce((map, r) => { map[r._id] = r.value; return map; }, {});
            const data = fullLabels.map(label => dataMap[label] || 0);
            
            finalResponse.datasets = [{ label: `Total ${graph_param}`, data: data }];
            
            return res.json(finalResponse);

        } else if (mode === 'compare') {
            const groupId = getGroupId(period);
            
            pipeline.push(
                { $group: { _id: { date: groupId, sku: '$items.sku' }, value: { $sum: `$items.${graph_param}` } } },
                { $group: { _id: '$_id.date', data: { $push: { k: '$_id.sku', v: '$value' } } } },
                { $project: { _id: 0, date: '$_id', data: { $arrayToObject: '$data' } } },
                { $sort: { 'date': 1 } }
            );

            const results = await db.collection(INVOICES_COLLECTION).aggregate(pipeline).toArray();

            const allSkus = results.reduce((ids, r) => { Object.keys(r.data).forEach(key => ids.add(key)); return ids; }, new Set());
            const productNames = await getProductNames(db, Array.from(allSkus));

            const datasets = Array.from(allSkus).map(sku => {
                const dataMap = results.reduce((map, r) => { map[r.date] = r.data[sku] || 0; return map; }, {});
                const data = fullLabels.map(label => dataMap[label] || 0);
                return { label: productNames[sku] || `SKU ${sku}`, data: data };
            });
            
            finalResponse.datasets = datasets;
            return res.json(finalResponse);
            
        } else {
            return res.status(400).json({ error: 'Invalid mode specified. Must be "combine" or "compare".' });
        }
    } catch (err) {
        console.error(`[ERROR] Trend calculation failed: ${err.message}`);
        res.status(500).json({ error: 'Internal server error during trend aggregation.' });
    }
});

// ----------------------------------------------------------------------
// --- ENDPOINT 2 (SLOW/BLOCKING): GET AI ANALYSIS ---
// ----------------------------------------------------------------------

/**
 * POST /api/v1/analytics/insights/analyze
 * Endpoint to start the slow AI analysis job SYNCHRONOUSLY.
 * The connection is held until the Gemini API returns the result.
 */
analyticsRouter.post('/insights/analyze', async (req, res) => {
    const { entity_id, entity_type, period, graph_param, mode, datasets, labels } = req.body;

    // The data for analysis is expected to be passed from the fast endpoint response (trend data)
    if (!datasets || !labels) {
        return res.status(400).json({ error: 'Missing chart data (datasets/labels) for analysis.' });
    }

    const entityName = (entity_type === 'org') ? 'Organization' : 
                        (entity_type === 'store' ? `Store ${entity_id}` : `Customer ${entity_id}`);
    
    console.log(`[API] Received request for synchronous AI analysis.`);

    try {
        // Await the slow AI analysis function
        const insightText = await getInsightsFromGemini(
            period, 
            graph_param, 
            labels, 
            datasets, 
            entityName, 
            mode
        );

        // Return the final result with 200 OK
        return res.status(200).json({
            success: true,
            insightText: insightText
        });

    } catch (error) {
        // Catch errors from the getInsightsFromGemini function
        console.error(`[ERROR] Synchronous AI analysis failed: ${error.message}`);
        return res.status(500).json({
            success: false,
            error: `Analysis failed: ${error.message}`
        });
    }
});


// --- START SERVER ---
app.use('/api/v1/analytics', analyticsRouter);

// Start the server
(async () => {
    await connectToDb(); 
    app.listen(PORT, () => {
        console.log('--------------------------------------------------');
        console.log(`[SERVER] 🚀 Analytics Backend running on http://localhost:${PORT}`);
        console.log(`[SERVER] ⚡ Fast Data endpoint: POST /api/v1/analytics/dashboard/trend`);
        console.log(`[SERVER] 🤖 Blocking AI Analysis endpoint: POST /api/v1/analytics/insights/analyze`);
        console.log('--------------------------------------------------');
    });
})();
