require('../packages/instrumentation/dist/index.js');
const express = require('express');
const app = express();
const port = 3099;

app.get('/api/test', (req, res) => {
  console.log('Received /api/test request');
  res.json({ success: true, message: 'Instrumentation works!' });
});

app.listen(port, () => {
  console.log(`Test app listening on port ${port}`);
});
