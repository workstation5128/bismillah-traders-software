'use strict';
// Register migrations in order. Never reorder, never edit a released one.
module.exports = [require('./001_foundation'), require('./002_products_inventory'), require('./003_parties_sales'), require('./004_purchases'), require('./005_money'), require('./006_sync'), require('./007_sale_returns'), require('./008_returnables')];
