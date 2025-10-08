require('dotenv').config();
const express = require('express');
const { MongoClient } = require('mongodb');
const cors = require('cors');
// 🐛 FIX: Import 'node-fetch' as the global 'fetch' is not available in standard Node.js environments.
const fetch = require('node-fetch');

const app = express();
app.use(express.json()); 
app.use(cors()); // allows all origins

const PORT = process.env.PORT || 5000;

// 🛠️ Structural Improvement: Define MONGO_URI with fallback here, and use it consistently.
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/analytics_db'; 

// Initialize MongoDB Client
const client = new MongoClient(MONGO_URI);

// Define collection names
const INVOICES_COLLECTION = 'invoices';
const CATALOGUE_COLLECTION = 'catalogues';
const STORES_COLLECTION = 'stores';
const USERS_COLLECTION = 'users'; 

// --- GEMINI API CONFIGURATION ---
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || ""; 
// Use the recommended model for text generation
const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${GEMINI_API_KEY}`;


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

// Connects to the database
async function connectToDb() {
    try {
        console.log('[DB] Attempting to connect to MongoDB and load models...');
        // Log the URI, truncated for security. Using the global MONGO_URI.
        console.log(`[DB] Using URI: ${MONGO_URI.substring(0, 30)}...`); 
        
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
 * NEW: Helper function to call the Gemini API for trend analysis.
 * The data size is small enough to send directly via the prompt.
 */
async function getInsightsFromGemini(period, graphParam, labels, datasets, entityName, mode) {
    if (!GEMINI_API_KEY) {
        return "Insight generation skipped: GEMINI_API_KEY is not set.";
    }

    console.log(`[GEMINI] Requesting trend analysis for mode: ${mode}...`);

    // 1. Format the data into a concise object for the prompt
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
    
    // 2. Construct the User Query
    let userQuery = `Analyze the following time-series data for the entity "${entityName}". 
    The metrics are aggregated by '${period}' for the parameter '${graphParam}'.`;
    
    // Add specific instructions based on the mode
    if (mode === 'combine') {
        userQuery += ` This data represents the combined metric across all filtered products.`;
    } else if (mode === 'compare') {
        userQuery += ` This data compares multiple products (datasets) against each other. Focus your analysis on product performance comparison, identifying leaders and laggards.`;
    }
    
    userQuery += `
    Note:
    - periods available are daily (today's hours 0-23), weekly (this week's days 1-7), monthly (this month'sdays 1-31), yearly (this year's months 1-12).
    - currency is in INR.
    - current date/time is ${new Date().toISOString()}.
    
    Provide a three-point executive summary (using bullet points) that highlights:
    1. The most significant trend (e.g., continuous growth, sharp decline, cyclicality).
    2. Any major anomalies (peaks or dips) and the label/time unit where they occurred.
    3. One actionable business insight or recommendation based on the data.
    
    Data to analyze (JSON format): ${JSON.stringify(dataSummary, null, 2)}`; // Use null, 2 for readability

    // 3. Define the System Instruction (Persona)
    const systemPrompt = "You are a world-class Retail Analytics Expert. Your response must be an executive summary of three focused bullet points based exclusively on the provided data. Do not include any introductory or concluding remarks (like 'Here is the summary...').";

    const payload = {
        contents: [{ parts: [{ text: userQuery }] }],
        systemInstruction: { parts: [{ text: systemPrompt }] },
    };

    try {
        // This fetch call should now work after requiring 'node-fetch'
        const response = await fetch(GEMINI_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const result = await response.json();
        const text = result.candidates?.[0]?.content?.parts?.[0]?.text || "Gemini Insight: Could not generate analysis.";
        return text.trim();

    } catch (error) {
        // This catch block now handles potential errors from the fetch call (e.g., network issues)
        console.error("[ERROR] Gemini API call failed:", error.message);
        return "Insight generation failed due to a network or API error.";
    }
}


// --- API ENDPOINTS ---

const analyticsRouter = express.Router();

/**
 * GET /api/v1/analytics/discovery/stores
 * Fetches unique store IDs/names from the Stores collection.
 */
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

/**
 * GET /api/v1/analytics/discovery/products
 * Fetches the list of products from the Catalogues collection for the filter sidebar.
 */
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

/**
 * GET /api/v1/analytics/discovery/users
 * Fetches the list of customers for auto-suggest from the Invoices collection.
 * It uses the phone number as the primary key and attempts to find a name if one exists.
 */
analyticsRouter.get('/discovery/users', async (req, res) => {
    console.log('[API] Fetching unique customer data from Invoices collection, keyed by phone.');
    try {
        const db = client.db();
        
        const customerPipeline = [
            // 1. Match documents that have a non-null, non-empty phone number
            {
                $match: {
                    "customerDetails.phone": { $exists: true, $ne: null, $ne: "" }
                }
            },
            // 2. Group by phone number (primary key)
            {
                $group: {
                    _id: "$customerDetails.phone",
                    // Collect all unique, non-null, non-empty names associated with this phone
                    uniqueNames: { 
                        $addToSet: { 
                            $cond: [
                                // Check if name is not null and not an empty string
                                { $and: [
                                    { $ne: ["$customerDetails.name", null] },
                                    { $ne: ["$customerDetails.name", ""] }
                                ]}, 
                                "$customerDetails.name", 
                                "$$REMOVE" // Exclude if name is missing or empty
                            ] 
                        } 
                    }
                }
            },
            // 3. Project the final structure
            {
                $project: {
                    _id: 0,
                    phone: "$_id",
                    // If uniqueNames array is not empty, take the first name, otherwise use null.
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


/**
 * POST /api/v1/analytics/dashboard/trend
 * Main endpoint for chart data aggregation using the Invoices collection.
 */
analyticsRouter.post('/dashboard/trend', async (req, res) => {
    const { entity_id, entity_type, period, graph_param, filters, mode } = req.body;
    
    // Get Entity Name for the LLM prompt (best guess)
    const entityName = (entity_type === 'org') ? 'Organization' : 
                       (entity_type === 'store' ? `Store ${entity_id}` : `Customer ${entity_id}`);
    
    // Validate required fields
    if (!entity_id || !period || !graph_param || !mode) {
        console.error('[ERROR] Trend request missing required parameters.', req.body);
        return res.status(400).json({ error: 'Missing required parameters: entity_id, period, graph_param, and mode are mandatory.' });
    }

    console.log(`[LOGIC] Aggregating data for Entity (${entity_id}) | Param: ${graph_param} | Period: ${period} | Mode: ${mode}`);

    try {
        const db = client.db();
        const { startDate, endDate } = getDateRange(period);
        const fullLabels = generateDateRange(period, endDate);
        
        // Final response object structure
        let finalResponse = {
            chartType: 'line',
            labels: fullLabels,
            datasets: [],
            insightText: 'Analyzing trend data...'
        };

        // Base Match Stage (Time Filtering)
        const matchStage = {
            dateTime: { $gte: startDate, $lte: endDate }
        };

        // --- UNIFIED SCOPE HANDLING: Org, Store, or Customer ---
        if (entity_id && entity_id !== 'ORG0000') {
            if (entity_type === 'store') { // Using entity_type for explicit checking
                // Case 1: Specific Store ID
                console.log(`[SCOPE] Filtering by store: ${entity_id}`);
                matchStage.storeId = entity_id;
            } else if (entity_type === 'customer') {
                // Case 2: Customer Phone Number
                console.log(`[SCOPE] Filtering by customer phone: ${entity_id}`);
                matchStage['customerDetails.phone'] = entity_id;
            }
        }
        // Case 3: entity_id is 'ORG0000', no store/customer filter applied.

        const unwindStage = { $unwind: '$items' };
        
        // --- FILTER HANDLING ---
        
        // 1. Product Filtering 
        if (filters && filters.products && filters.products.length > 0) {
            matchStage['items.sku'] = { $in: filters.products };
        }
        
        // Add Fields Stage (Crucial for calculating profit)
        const addFieldsStage = {
            $addFields: {
                'items.profit': {
                    $subtract: [
                        '$items.totalAmount', // Assuming totalAmount here means the item's revenue
                        {
                            $subtract: [
                                { $multiply: ['$items.pricePerUnit', '$items.quantity'] }, // Total Price
                                '$items.discount' // Subtract discount
                            ]
                        } 
                    ]
                }
            }
        };

        let pipeline = [
            unwindStage,
            addFieldsStage,
            { $match: matchStage } // Match stage is placed after unwind/addFields to use `items.sku` and `items.profit`
        ];

        // --- COMBINE MODE: Single Line Chart ---
        if (mode === 'combine') {
            const groupId = getGroupId(period);
            pipeline.push(
                {
                    $group: {
                        _id: groupId,
                        value: { $sum: `$items.${graph_param}` }
                    }
                },
                { $sort: { '_id': 1 } }
            );

            const results = await db.collection(INVOICES_COLLECTION).aggregate(pipeline).toArray();

            // Fill in missing data points with zero
            const dataMap = results.reduce((map, r) => {
                map[r._id] = r.value;
                return map;
            }, {});
            
            const data = fullLabels.map(label => dataMap[label] || 0);
            
            const datasets = [{
                    label: `Total ${graph_param}`,
                    data: data
            }];
            
            // --- LLM INSIGHT GENERATION (UPDATED CALL) ---
            finalResponse.datasets = datasets;
            finalResponse.insightText = await getInsightsFromGemini(period, graph_param, fullLabels, datasets, entityName, mode);
            // -------------------------------------
            
            return res.json(finalResponse);

        // --- COMPARE MODE: Multi-Line Chart (by Product SKU) ---
        } else if (mode === 'compare') {
            const groupId = getGroupId(period);
            
            pipeline.push(
                // Group 1: Aggregate metric by time unit AND sku
                {
                    $group: {
                        _id: {
                            date: groupId,
                            sku: '$items.sku'
                        },
                        value: { $sum: `$items.${graph_param}` }
                    }
                },
                // Group 2: Pivot the results, grouping by date and putting SKUs into an array (k/v pair)
                {
                    $group: {
                        _id: '$_id.date',
                        data: {
                            $push: {
                                k: '$_id.sku',
                                v: '$value', 
                            }
                        }
                    }
                },
                // Project 1: Convert the k/v array into an object (SKU: value)
                {
                    $project: {
                        _id: 0,
                        date: '$_id',
                        data: { $arrayToObject: '$data' }
                    }
                },
                { $sort: { 'date': 1 } }
            );

            const results = await db.collection(INVOICES_COLLECTION).aggregate(pipeline).toArray();

            // Extract all unique SKUs from the result set
            const allSkus = results.reduce((ids, r) => {
                Object.keys(r.data).forEach(key => ids.add(key));
                return ids;
            }, new Set());
            
            // Fetch descriptive names for the SKUs
            const productNames = await getProductNames(db, Array.from(allSkus));

            // Structure data for the chart
            const datasets = Array.from(allSkus).map(sku => {
                const dataMap = results.reduce((map, r) => {
                    map[r.date] = r.data[sku] || 0;
                    return map;
                }, {});

                // Ensure data array covers all possible labels (filling in gaps with 0)
                const data = fullLabels.map(label => dataMap[label] || 0);

                return {
                    label: productNames[sku] || `SKU ${sku}`,
                    data: data,
                };
            });
            
            // --- LLM INSIGHT GENERATION (UPDATED CALL) ---
            finalResponse.datasets = datasets;
            finalResponse.insightText = await getInsightsFromGemini(period, graph_param, fullLabels, datasets, entityName, mode);
            // -------------------------------------

            return res.json(finalResponse);
            
        } else {
            return res.status(400).json({ error: 'Invalid mode specified. Must be "combine" or "compare".' });
        }
    } catch (err) {
        console.error(`[ERROR] Trend calculation failed: Actual MongoDB query failed. | Details: ${err.message}, Request:`, req.body);
        res.status(500).json({ error: 'Internal server error during trend aggregation.' });
    }
});


// --- START SERVER ---
app.use('/api/v1/analytics', analyticsRouter);

// Start the server
(async () => {
    // Use new connect function
    await connectToDb(); 
    app.listen(PORT, () => {
        console.log('--------------------------------------------------');
        console.log(`[SERVER] 🚀 Analytics Backend running on http://localhost:${PORT}`);
        console.log('--------------------------------------------------');
    });
})();
