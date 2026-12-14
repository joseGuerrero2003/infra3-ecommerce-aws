require('./setup');
const request = require('supertest');
const createApp = require('../src/config/app');
const { sequelize, Product } = require('../src/models');

const app = createApp();

const register = async (username) => {
  const res = await request(app).post('/api/auth/register').send({
    username, email: `${username}@test.com`, password: 'Password1',
  });
  return res.body.data.accessToken;
};

let token;
let otherToken;
let product;

beforeAll(async () => {
  await sequelize.sync({ force: true });
  token = await register('cartuser');
  otherToken = await register('otheruser');
});

beforeEach(async () => {
  product = await Product.create({ name: 'Teclado', price: 50.5, stock: 5, category: 'Test' });
});

afterAll(async () => {
  await sequelize.close();
});

const auth = (t) => ({ Authorization: `Bearer ${t}` });

describe('Carrito', () => {
  it('requiere autenticación', async () => {
    const res = await request(app).get('/api/cart');
    expect(res.statusCode).toBe(401);
  });

  it('devuelve un carrito vacío si el usuario no tiene uno', async () => {
    const res = await request(app).get('/api/cart').set(auth(otherToken));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.cart.items).toEqual([]);
  });

  it('agrega un producto, acumula cantidades y calcula el total', async () => {
    let res = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 2 });
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toBe('Item added to cart');

    res = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 1 });
    expect(res.body.message).toBe('Cart item updated');
    expect(res.body.data.item.quantity).toBe(3);

    res = await request(app).get('/api/cart').set(auth(token));
    const line = res.body.data.cart.items.find((i) => i.product_id === product.id);
    expect(line.quantity).toBe(3);
    expect(res.body.data.cart.total).toBe('151.50');

    await request(app).delete('/api/cart').set(auth(token));
  });

  it('rechaza cantidades mayores al stock', async () => {
    const res = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 6 });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Insufficient stock');
  });

  it('rechaza productos inexistentes o inactivos', async () => {
    await product.update({ is_active: false });
    const res = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 1 });
    expect(res.statusCode).toBe(404);
  });

  it('valida la entrada (UUID y cantidad mínima)', async () => {
    const res = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: 'no-es-uuid', quantity: 0 });
    expect(res.statusCode).toBe(400);
  });

  it('actualiza y elimina un ítem propio', async () => {
    const add = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 1 });
    const itemId = add.body.data.item.id;

    let res = await request(app).put(`/api/cart/items/${itemId}`).set(auth(token)).send({ quantity: 4 });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.item.quantity).toBe(4);

    res = await request(app).put(`/api/cart/items/${itemId}`).set(auth(token)).send({ quantity: 99 });
    expect(res.statusCode).toBe(400);

    res = await request(app).delete(`/api/cart/items/${itemId}`).set(auth(token));
    expect(res.statusCode).toBe(200);

    res = await request(app).delete(`/api/cart/items/${itemId}`).set(auth(token));
    expect(res.statusCode).toBe(404);
  });

  it('impide modificar o borrar ítems del carrito de otro usuario', async () => {
    const add = await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 1 });
    const itemId = add.body.data.item.id;

    let res = await request(app).put(`/api/cart/items/${itemId}`).set(auth(otherToken)).send({ quantity: 2 });
    expect(res.statusCode).toBe(403);
    res = await request(app).delete(`/api/cart/items/${itemId}`).set(auth(otherToken));
    expect(res.statusCode).toBe(403);

    await request(app).delete('/api/cart').set(auth(token));
  });

  it('vacía el carrito', async () => {
    await request(app).post('/api/cart/items').set(auth(token))
      .send({ product_id: product.id, quantity: 1 });
    const res = await request(app).delete('/api/cart').set(auth(token));
    expect(res.statusCode).toBe(200);
    const cart = await request(app).get('/api/cart').set(auth(token));
    expect(cart.body.data.cart.items).toHaveLength(0);
  });
});
