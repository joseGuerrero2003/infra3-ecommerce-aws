require('./setup');
const request = require('supertest');
const createApp = require('../src/config/app');
const {
  sequelize, User, Product, Order, OrderItem, CartItem,
} = require('../src/models');
const { generateAccessToken } = require('../src/utils/jwt.utils');

const app = createApp();

// Los usuarios se crean directamente y el token se firma con la misma utilidad
// que usa la API: /api/auth tiene un límite de 10 peticiones cada 15 minutos
// (probado en auth.test.js) y este archivo necesita más usuarios.
const register = async (username) => {
  const user = await User.create({
    username, email: `${username}@test.com`, password_hash: 'no-usado-en-estas-pruebas', role: 'customer',
  });
  return generateAccessToken({ id: user.id, role: user.role });
};

const auth = (t) => ({ Authorization: `Bearer ${t}` });

const checkoutBody = {
  shipping_address: { name: 'Ana Pérez', address: 'Calle 5 # 10-20', city: 'Cali' },
  payment: { card_number: '4111111111111111', expiry: '12/30', cvv: '123' },
};

const addToCart = (token, productId, quantity) => request(app)
  .post('/api/cart/items').set(auth(token)).send({ product_id: productId, quantity });

beforeEach(async () => {
  await sequelize.sync({ force: true });
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  await sequelize.close();
});

describe('Checkout', () => {
  it('rechaza el checkout con el carrito vacío', async () => {
    const token = await register('buyer');
    const res = await request(app).post('/api/orders/checkout').set(auth(token)).send(checkoutBody);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Cart is empty');
  });

  it('valida la dirección y los datos de pago', async () => {
    const token = await register('buyer');
    const res = await request(app).post('/api/orders/checkout').set(auth(token))
      .send({ shipping_address: {}, payment: {} });
    expect(res.statusCode).toBe(400);
  });

  it('crea la orden, descuenta el stock y vacía el carrito', async () => {
    const token = await register('buyer');
    const a = await Product.create({ name: 'Mouse', price: 20, stock: 10 });
    const b = await Product.create({ name: 'Monitor', price: 300.25, stock: 3 });
    await addToCart(token, a.id, 2);
    await addToCart(token, b.id, 1);

    const res = await request(app).post('/api/orders/checkout').set(auth(token)).send(checkoutBody);
    expect(res.statusCode).toBe(201);
    expect(res.body.data.order.total_amount).toBe('340.25');
    expect(res.body.data.order.items).toHaveLength(2);
    expect(res.body.data.transaction_id).toMatch(/^TXN-/);

    await a.reload();
    await b.reload();
    expect(a.stock).toBe(8);
    expect(b.stock).toBe(2);
    expect(await CartItem.count()).toBe(0);
  });

  it('rechaza la compra si el stock cambió después de agregar al carrito', async () => {
    const token = await register('buyer');
    const p = await Product.create({ name: 'Cámara', price: 100, stock: 2 });
    await addToCart(token, p.id, 2);
    await p.update({ stock: 1 });

    const res = await request(app).post('/api/orders/checkout').set(auth(token)).send(checkoutBody);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe('Insufficient stock for Cámara');
    expect(await Order.count()).toBe(0);
    expect(await CartItem.count()).toBe(1);
  });

  it('revierte todo si un paso falla a mitad de la compra (transacción)', async () => {
    const token = await register('buyer');
    const p = await Product.create({ name: 'Audífonos', price: 80, stock: 5 });
    await addToCart(token, p.id, 2);

    jest.spyOn(OrderItem, 'bulkCreate').mockRejectedValueOnce(new Error('fallo simulado'));

    const res = await request(app).post('/api/orders/checkout').set(auth(token)).send(checkoutBody);
    expect(res.statusCode).toBe(500);

    await p.reload();
    expect(p.stock).toBe(5);
    expect(await Order.count()).toBe(0);
    expect(await CartItem.count()).toBe(1);
  });

  it('no vende más unidades de las que hay con compras simultáneas', async () => {
    const t1 = await register('buyer1');
    const t2 = await register('buyer2');
    const p = await Product.create({ name: 'Última unidad', price: 10, stock: 1 });
    await addToCart(t1, p.id, 1);
    await addToCart(t2, p.id, 1);

    const results = await Promise.all([
      request(app).post('/api/orders/checkout').set(auth(t1)).send(checkoutBody),
      request(app).post('/api/orders/checkout').set(auth(t2)).send(checkoutBody),
    ]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 400]);

    await p.reload();
    expect(p.stock).toBe(0);
    expect(await Order.count()).toBe(1);
  });
});

describe('Checkout concurrente', () => {
  it('un doble envío del mismo usuario crea una sola orden', async () => {
    const token = await register('doubleclick');
    const p = await Product.create({ name: 'Silla', price: 120, stock: 10 });
    await addToCart(token, p.id, 2);

    const results = await Promise.all([
      request(app).post('/api/orders/checkout').set(auth(token)).send(checkoutBody),
      request(app).post('/api/orders/checkout').set(auth(token)).send(checkoutBody),
    ]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 400]);
    expect(results.find((r) => r.statusCode === 400).body.message).toBe('Cart is empty');

    await p.reload();
    expect(p.stock).toBe(8);
    expect(await Order.count()).toBe(1);
  });

  it('compras simultáneas de los mismos productos en distinto orden no producen deadlock', async () => {
    const products = await Promise.all(
      ['A', 'B', 'C', 'D'].map((n) => Product.create({ name: `Producto ${n}`, price: 5, stock: 100 })),
    );
    const buyers = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => register(`crossbuyer${i}`)));
    for (const [i, token] of buyers.entries()) {
      const ordered = i % 2 === 0 ? products : [...products].reverse();
      for (const p of ordered) await addToCart(token, p.id, 1);
    }

    const results = await Promise.all(buyers.map((token) => request(app)
      .post('/api/orders/checkout').set(auth(token)).send(checkoutBody)));
    expect(results.map((r) => r.statusCode)).toEqual(buyers.map(() => 201));

    for (const p of products) {
      await p.reload();
      expect(p.stock).toBe(94);
    }
  });
});

describe('Consulta de órdenes', () => {
  it('lista solo las órdenes del usuario y protege las ajenas', async () => {
    const owner = await register('owner');
    const intruder = await register('intruder');
    const p = await Product.create({ name: 'Libro', price: 15, stock: 5 });
    await addToCart(owner, p.id, 1);
    const checkout = await request(app).post('/api/orders/checkout').set(auth(owner)).send(checkoutBody);
    const orderId = checkout.body.data.order.id;

    let res = await request(app).get('/api/orders').set(auth(owner));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.orders).toHaveLength(1);

    res = await request(app).get(`/api/orders/${orderId}`).set(auth(owner));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.order.items[0].product.name).toBe('Libro');

    res = await request(app).get('/api/orders').set(auth(intruder));
    expect(res.body.data.orders).toHaveLength(0);

    res = await request(app).get(`/api/orders/${orderId}`).set(auth(intruder));
    expect(res.statusCode).toBe(404);
  });

  it('requiere autenticación', async () => {
    const res = await request(app).get('/api/orders');
    expect(res.statusCode).toBe(401);
  });
});
