'use strict';

const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

// La contraseña inicial del administrador nunca va en el código.
// En AWS la entrega el UserData desde SSM Parameter Store
// (/<proyecto>/<entorno>/app/admin-password); en local, desde backend/.env.
const getAdminPassword = () => {
  const password = process.env.ADMIN_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('ADMIN_PASSWORD no está definida o tiene menos de 8 caracteres');
  }
  return password;
};

module.exports = {
  async up(queryInterface) {
    const hash = await bcrypt.hash(getAdminPassword(), 10);
    await queryInterface.bulkInsert('users', [
      {
        id: uuidv4(),
        username: 'admin',
        email: process.env.ADMIN_EMAIL || 'admin@ecommerce.com',
        password_hash: hash,
        role: 'admin',
        created_at: new Date(),
        updated_at: new Date(),
      },
    ], {});
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('users', { username: 'admin' }, {});
  },

  getAdminPassword,
};
