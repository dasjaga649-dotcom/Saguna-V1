require('dotenv').config();
const express = require('express');
const { MongoClient } = require('mongodb');
const cors = require('cors');

const app = express();
app.use(express.json());
app.use(cors()); // allows all origins

const mongoUri = process.env.MONGO_URI;
const client = new MongoClient(mongoUri);

// Define collection names
const INVOICES_COLLECTION = 'invoices';
const CATALOGUE_COLLECTION = 'catalogues';
const STORES_COLLECTION = 'stores';

async function connectToDb() {
    try {
        await client.connect();
        console.log('Successfully connected to MongoDB! 🥳');
    } catch (err) {
        console.error('Failed to connect to MongoDB', err);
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
    let now = new Date();
    if (period === 'daily') {
        for (let i = 0; i < 24; i++) {
            labels.push(i);
        }
    } else if (period === 'weekly') {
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

// Discovery Endpoints (already working, no changes needed)
app.get('/api/v1/analytics/discovery/products', async (req, res) => {
    try {
        const db = client.db();
        const products = await db.collection(CATALOGUE_COLLECTION)
            .find({}, { projection: { sku: 1, itemName: 1, _id: 0 } })
            .toArray();
        res.json(products);
    } catch (err) {
        console.error('Failed to fetch products:', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.get('/api/v1/analytics/discovery/stores', async (req, res) => {
    try {
        const db = client.db();
        const stores = await db.collection(STORES_COLLECTION)
            .find({}, { projection: { storeId: 1, storeName: 1, _id: 0 } })
            .toArray();
        res.json(stores);
    } catch (err) {
        console.error('Failed to fetch stores:', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Updated Trend Chart Endpoint
app.post('/api/v1/analytics/dashboard/trend', async (req, res) => {
    const { store_id, period, graph_param, filters, mode } = req.body;
    
    if (!store_id || !period || !graph_param || !mode) {
        return res.status(400).json({ error: 'Missing required parameters: store_id, period, graph_param, and mode are mandatory.' });
    }

    const db = client.db();
    const { startDate, endDate } = getDateRange(period);
    const fullLabels = generateDateRange(period, endDate);

    const matchStage = {
        dateTime: { $gte: startDate, $lte: endDate }
    };

    if (store_id !== 'ORG0000') {
        matchStage.storeId = store_id;
    }

    const unwindStage = { $unwind: '$items' };
    
    if (filters && filters.products && filters.products.length > 0) {
        matchStage['items.sku'] = { $in: filters.products };
    }

    const addFieldsStage = {
        $addFields: {
            'items.profit': {
                $subtract: ['$items.totalAmount', {
                    $subtract: [
                        { $multiply: ['$items.pricePerUnit', '$items.quantity'] },
                        '$items.discount'
                    ]
                }]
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
        
        return res.json({
            chartType: 'line',
            labels: fullLabels,
            datasets: [{
                label: `Total ${graph_param}`,
                data: data
            }]
        });

    } else if (mode === 'compare') {
        const groupId = getGroupId(period);
        
        pipeline.push(
            {
                $group: {
                    _id: {
                        date: groupId,
                        sku: '$items.sku'
                    },
                    value: { $sum: `$items.${graph_param}` }
                }
            },
            {
                $group: {
                    _id: '$_id.date',
                    data: {
                        $push: {
                            k: '$_id.sku',
                            v: '$value'
                        }
                    }
                }
            },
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

        const allSkus = results.reduce((ids, r) => {
            Object.keys(r.data).forEach(key => ids.add(key));
            return ids;
        }, new Set());
        
        const productNames = await getProductNames(db, Array.from(allSkus));

        const datasets = Array.from(allSkus).map(sku => {
            const dataMap = results.reduce((map, r) => {
                map[r.date] = r.data[sku] || 0;
                return map;
            }, {});

            const data = fullLabels.map(label => dataMap[label] || 0);

            return {
                label: productNames[sku] || `SKU ${sku}`,
                data: data,
            };
        });
        
        return res.json({
            chartType: 'line',
            labels: fullLabels,
            datasets: datasets
        });
        
    } else {
        return res.status(400).json({ error: 'Invalid mode specified. Must be "combine" or "compare".' });
    }
});

// Start the server
const port = process.env.PORT || 5000;
(async () => {
    await connectToDb();
    app.listen(port, () => {
        console.log(`Server is running on http://localhost:${port}`);
    });
})();
/*
require('dotenv').config();
const express = require('express');
const { MongoClient } = require('mongodb');
const cors = require('cors');

const app = express();
app.use(express.json());
app.use(cors()); // allows all origins

// 🔹 Logging middleware (logs each request)
app.use((req, res, next) => {
    const now = new Date().toISOString();
    console.log(`[${now}] ${req.method} ${req.originalUrl}`, {
        body: req.body,
        query: req.query,
        params: req.params
    });
    next();
});

const mongoUri = process.env.MONGO_URI;
const client = new MongoClient(mongoUri);

// Define collection names
const INVOICES_COLLECTION = 'invoices';
const CATALOGUE_COLLECTION = 'catalogue';
const STORES_COLLECTION = 'stores';

async function connectToDb() {
    try {
        await client.connect();
        console.log('Successfully connected to MongoDB! 🥳');
    } catch (err) {
        console.error('Failed to connect to MongoDB', err);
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
    let now = new Date();
    if (period === 'daily') {
        for (let i = 0; i < 24; i++) {
            labels.push(i);
        }
    } else if (period === 'weekly') {
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const startDay = new Date(now.setDate(now.getDate() - now.getDay()));
        for (let i = 0; i < 7; i++) {
            const day = new Date(startDay);
            day.setDate(day.getDate() + i);
            labels.push(days[day.getDay()]);
        }
    } else if (period === 'monthly') {
        for (let i = 1; i <= new Date(endDate.getFullYear(), endDate.getMonth() + 1, 0).getDate(); i++) {
            labels.push(i);
        }
    } else if (period === 'yearly') {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        for (let i = 0; i < 12; i++) {
            labels.push(months[i]);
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

// New Discovery Endpoints (same as before)
app.get('/api/v1/analytics/discovery/products', async (req, res) => {
    try {
        const db = client.db();
        const products = await db.collection(CATALOGUE_COLLECTION)
            .find({}, { projection: { sku: 1, itemName: 1, _id: 0 } })
            .toArray();
        res.json(products);
    } catch (err) {
        console.error('Failed to fetch products:', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.get('/api/v1/analytics/discovery/stores', async (req, res) => {
    try {
        const db = client.db();
        const stores = await db.collection(STORES_COLLECTION)
            .find({}, { projection: { storeId: 1, storeName: 1, _id: 0 } })
            .toArray();
        res.json(stores);
    } catch (err) {
        console.error('Failed to fetch stores:', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Updated Trend Chart Endpoint
app.post('/api/v1/analytics/dashboard/trend', async (req, res) => {
    const { store_id, period, graph_param, filters, mode } = req.body;
    
    if (!store_id || !period || !graph_param || !mode) {
        return res.status(400).json({ error: 'Missing required parameters: store_id, period, graph_param, and mode are mandatory.' });
    }

    const db = client.db();
    const { startDate, endDate } = getDateRange(period);
    const fullLabels = generateDateRange(period, endDate);

    const matchStage = {
        dateTime: { $gte: startDate, $lte: endDate }
    };

    if (store_id !== 'ORG0000') {
        matchStage.storeId = store_id;
    }

    const unwindStage = { $unwind: '$items' };
    
    if (filters && filters.products && filters.products.length > 0) {
        matchStage['items.sku'] = { $in: filters.products };
    }

    const addFieldsStage = {
        $addFields: {
            'items.profit': {
                $subtract: ['$items.totalAmount', {
                    $subtract: [
                        { $multiply: ['$items.pricePerUnit', '$items.quantity'] },
                        '$items.discount'
                    ]
                }]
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
        
        return res.json({
            chartType: 'line',
            labels: fullLabels,
            datasets: [{
                label: `Total ${graph_param}`,
                data: data
            }]
        });

    } else if (mode === 'compare') {
        const groupId = getGroupId(period);
        
        pipeline.push(
            {
                $group: {
                    _id: {
                        date: groupId,
                        sku: '$items.sku'
                    },
                    value: { $sum: `$items.${graph_param}` }
                }
            },
            {
                $group: {
                    _id: '$_id.date',
                    data: {
                        $push: {
                            k: '$_id.sku',
                            v: '$value'
                        }
                    }
                }
            },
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

        const allSkus = results.reduce((ids, r) => {
            Object.keys(r.data).forEach(key => ids.add(key));
            return ids;
        }, new Set());
        
        const productNames = await getProductNames(db, Array.from(allSkus));

        const datasets = Array.from(allSkus).map(sku => {
            // Fill in missing data points for each SKU
            const dataMap = results.reduce((map, r) => {
                map[r.date] = r.data[sku] || 0;
                return map;
            }, {});

            const data = fullLabels.map(label => dataMap[label] || 0);

            return {
                label: productNames[sku] || `SKU ${sku}`,
                data: data,
            };
        });
        
        return res.json({
            chartType: 'line',
            labels: fullLabels,
            datasets: datasets
        });
        
    } else {
        return res.status(400).json({ error: 'Invalid mode specified. Must be "combine" or "compare".' });
    }
});

// Start the server
const port = process.env.PORT || 5000;
(async () => {
    await connectToDb();
    app.listen(port, () => {
        console.log(`Server is running on http://localhost:${port}`);
    });
})();
*/