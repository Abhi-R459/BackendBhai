const express = require('express');
const app = express();
const port = 3098;

app.get('/api/hello', (req, res) => {
  console.log('Received /api/hello request');
  res.json({ message: 'Hello World!' });
});

app.listen(port, () => {
  console.log(`Hello app listening on port ${port}`);
});
