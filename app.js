const express = require('express');
const cors = require('cors');
require('dotenv').config({ quiet: true });
const sequelize = require('./config/database');
require('./models/associations');
require('./models/User');

const app = express();

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cors());
app.use('/uploads', express.static('uploads'));
// Mismo contenido bajo el prefijo de la API, para que el frontend arme las URLs desde VITE_API_URL
app.use('/vete2/uploads', express.static('uploads'));

// Database Sync
sequelize.sync({ alter: false })
    .then(() => console.log('Database connected and synchronized.'))
    .catch(err => console.error('Error synchronizing DB:', err));

// Routes
app.use('/vete2/api/login', require('./routes/authRouter.js'));
app.use('/vete2/api/user', require('./routes/userRouter.js'));
app.use('/vete2/api/owner', require('./routes/ownerRouter.js'));
app.use('/vete2/api/pet', require('./routes/petRouter.js'));

// Historia clinica (antes backend univet)
app.use('/vete2/api/data/', require('./routes/dataRouter.js'));
app.use('/vete2/api/owner-history', require('./routes/ownerHistoryRouter.js'));
app.use('/vete2/api/pet-history', require('./routes/petHistoryRouter.js'));
app.use('/vete2/api/medical-record', require('./routes/medicalRecordRouter.js'));
app.use('/vete2/api/consultation', require('./routes/consultationRouter.js'));
app.use('/vete2/api/location', require('./routes/locationRouter.js'));
app.use('/vete2/api/catalog', require('./routes/catalogRouter.js'));
app.use('/vete2/api/report', require('./routes/reportRouter.js'));
app.use('/vete2/api/ai', require('./routes/aiRouter.js'));
app.use('/vete2/api/jornadas', require('./routes/jornadaRoutes.js'));

//Haciendo pRUEBA fgfgfgfg

const PORT = process.env.PORT || 4000;

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});