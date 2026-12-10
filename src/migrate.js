'use strict';
const { migrate, pool } = require('./db');

migrate()
  .then(() => console.log('Datenbank ist aktuell.'))
  .catch(e => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
