const { sequelize, Cart, CartItem, Product, Order, OrderItem } = require('../models');
const { success, created, notFound, badRequest } = require('../utils/responseHelper');
const logger = require('../utils/logger');

// Pago simulado: el proyecto no integra una pasarela real.
const simulatePayment = () => {
  return { success: true, transaction_id: `TXN-${Date.now()}`, status: 'paid' };
};

// Error de negocio que aborta la transacción y se responde como 400.
class CheckoutError extends Error {}

const checkout = async (req, res, next) => {
  try {
    const { shipping_address } = req.body;

    // Toda la compra ocurre en una sola transacción: si cualquier paso falla,
    // no queda una orden sin descontar stock ni un carrito vaciado a medias.
    const { order, paymentResult, total } = await sequelize.transaction(async (transaction) => {
      // 1. Bloquea el carrito del usuario (SELECT ... FOR UPDATE). Un doble envío
      //    espera aquí hasta que el primero termine y luego encuentra el carrito vacío,
      //    en lugar de crear una segunda orden con los mismos ítems.
      const cart = await Cart.findOne({
        where: { user_id: req.user.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      // Los ítems se leen después de tener el bloqueo, para ver el estado ya confirmado.
      const items = cart ? await CartItem.findAll({
        where: { cart_id: cart.id },
        include: [{ model: Product, as: 'product' }],
        transaction,
      }) : [];

      if (!items.length) {
        throw new CheckoutError('Cart is empty');
      }

      // 2. Bloquea las filas de los productos hasta el commit, así dos compras
      //    simultáneas no pueden vender el mismo stock. El orden fijo por id hace
      //    que todas las transacciones tomen los bloqueos en la misma secuencia
      //    y evita deadlocks entre carritos con los mismos productos.
      const products = await Product.findAll({
        where: { id: items.map((item) => item.product_id) },
        order: [['id', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const productsById = new Map(products.map((p) => [p.id, p]));

      for (const item of items) {
        const product = productsById.get(item.product_id);
        if (!product || product.stock < item.quantity) {
          throw new CheckoutError(`Insufficient stock for ${item.product.name}`);
        }
      }

      const orderTotal = items.reduce((sum, item) => {
        return sum + parseFloat(productsById.get(item.product_id).price) * item.quantity;
      }, 0);

      const payment = simulatePayment();

      const newOrder = await Order.create({
        user_id: req.user.id,
        total_amount: orderTotal.toFixed(2),
        status: 'processing',
        payment_status: payment.status,
        shipping_address,
      }, { transaction });

      await OrderItem.bulkCreate(items.map((item) => ({
        order_id: newOrder.id,
        product_id: item.product_id,
        quantity: item.quantity,
        unit_price: productsById.get(item.product_id).price,
      })), { transaction });

      for (const item of items) {
        await productsById.get(item.product_id).decrement('stock', { by: item.quantity, transaction });
      }

      await CartItem.destroy({ where: { cart_id: cart.id }, transaction });

      return { order: newOrder, paymentResult: payment, total: orderTotal };
    });

    const fullOrder = await Order.findByPk(order.id, {
      include: [{ model: OrderItem, as: 'items', include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'image_url'] }] }],
    });

    logger.info('Order created', { orderId: order.id, userId: req.user.id, total });

    return created(res, {
      order: fullOrder,
      transaction_id: paymentResult.transaction_id,
    }, 'Order placed successfully');
  } catch (err) {
    if (err instanceof CheckoutError) return badRequest(res, err.message);
    next(err);
  }
};

const listOrders = async (req, res, next) => {
  try {
    const orders = await Order.findAll({
      where: { user_id: req.user.id },
      order: [['created_at', 'DESC']],
      include: [{ model: OrderItem, as: 'items' }],
    });
    return success(res, { orders });
  } catch (err) {
    next(err);
  }
};

const getOrder = async (req, res, next) => {
  try {
    const order = await Order.findOne({
      where: { id: req.params.id, user_id: req.user.id },
      include: [{
        model: OrderItem,
        as: 'items',
        include: [{ model: Product, as: 'product', attributes: ['id', 'name', 'image_url', 'price'] }],
      }],
    });
    if (!order) return notFound(res, 'Order not found');
    return success(res, { order });
  } catch (err) {
    next(err);
  }
};

module.exports = { checkout, listOrders, getOrder };
