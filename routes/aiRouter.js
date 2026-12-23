const express = require('express');
const checkAuth = require('../middlewares/validar-token.js');
const { chat } = require('../controllers/aiController.js');
const router = express.Router();

router.post('/chat', checkAuth, chat);


module.exports = router;