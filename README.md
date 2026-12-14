# TechShop — Plataforma e-commerce en AWS con infraestructura como código

Proyecto final de **Infraestructura III — Universidad Icesi (2026)**.
Aplicación de comercio electrónico (Node.js/Express + PostgreSQL) desplegada en AWS, con toda la infraestructura definida en **AWS CloudFormation** y un flujo de **CI/CD en GitHub Actions**.

![CloudFormation](https://img.shields.io/badge/IaC-CloudFormation-FF9900?logo=amazonaws&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/CI%2FCD-GitHub%20Actions-2088FF?logo=githubactions&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?logo=postgresql&logoColor=white)

---

## Qué demuestra este proyecto

- **Infraestructura como código modular:** 5 stacks de CloudFormation desacoplados mediante *exports/imports* (red, seguridad, base de datos, cómputo y monitoreo).
- **Red segmentada:** VPC con subredes públicas y privadas en dos zonas de disponibilidad, Internet Gateway, NAT Gateway y Bastion Host opcional.
- **Alta disponibilidad en la capa de aplicación:** Auto Scaling Group con Launch Template, una instancia por zona de disponibilidad y escalamiento automático por CPU (target tracking, mínimo 2 y máximo 3 instancias) detrás del Application Load Balancer.
- **Base de datos gestionada:** PostgreSQL en Amazon RDS, ubicada en subredes privadas, accesible solo desde la capa de aplicación y cifrada en reposo.
- **Gestión de secretos:** la contraseña de RDS y las llaves JWT viven en SSM Parameter Store como `SecureString`; ni el Launch Template ni los parámetros de CloudFormation los contienen.
- **IAM de mínimo privilegio:** el rol de las instancias solo puede leer los parámetros bajo `/ecommerce/<entorno>/`.
- **Observabilidad:** alarmas de CloudWatch (CPU de EC2 y RDS, errores 5XX y latencia del ALB), notificaciones por SNS y grupos de logs.
- **CI/CD:** cada push y pull request ejecuta ESLint, 31 pruebas del backend (Jest + Supertest) contra un PostgreSQL efímero, `cfn-lint` sobre los templates y `shellcheck` sobre los scripts; el despliegue actualiza el stack y reemplaza las instancias sin cortar el servicio (*instance refresh*).
- **Backend con buenas prácticas:** autenticación JWT con refresh tokens, Helmet, limitación de peticiones, validación de entradas, checkout transaccional con bloqueo de filas (sin sobreventa), migraciones con Sequelize y logs con Winston.

## Arquitectura

```
                         Internet
                            │
┌───────────────────────────┼──────────────────────────────┐
│ VPC 10.0.0.0/16           ▼                              │
│                                                          │
│  Subredes públicas (10.0.1.0/24, 10.0.2.0/24)            │
│   ┌──────────────────────────┐   ┌──────────────┐        │
│   │ Application Load Balancer│   │ Bastion Host │        │
│   │ health check: /health    │   └──────────────┘        │
│   └────────────┬─────────────┘     NAT Gateway           │
│                │                                         │
│  Subredes privadas (10.0.10.0/24, 10.0.20.0/24)          │
│   ┌────────────▼─────────────────────────────┐           │
│   │ Auto Scaling Group (2–3, target CPU 50%) │           │
│   │  EC2 AZ-a          EC2 AZ-b              │           │
│   │  Node.js + PM2     Node.js + PM2         │           │
│   └────────────┬─────────────────────────────┘           │
│   ┌────────────▼─────────────┐                           │
│   │ RDS PostgreSQL 15        │                           │
│   └──────────────────────────┘                           │
└──────────────────────────────────────────────────────────┘
        CloudWatch · SNS · Systems Manager
```

## Evidencia del despliegue

Desplegado el 2 de noviembre de 2026 en `us-east-2` con `scripts/cloudshell-bootstrap.sh` (`AWS_REGION=us-east-2`, `NO_NAT=true`; 5 stacks en `CREATE_COMPLETE`). La región por defecto de los scripts es `us-east-1`; cualquier región se elige con `AWS_REGION`.

> Esta evidencia corresponde a la versión desplegada el 2 de noviembre. Los cambios posteriores de seguridad (secretos en SSM, IAM acotado, RDS cifrado, checkout transaccional) están validados con pruebas locales y `cfn-lint`, pero aún no se han vuelto a desplegar en AWS; ver [Pruebas y resultados](#pruebas-y-resultados).

![Stacks de CloudFormation](docs/evidence/cloudformation-stacks.png)

**La tienda sirviendo tráfico a través del Application Load Balancer (catálogo leído desde RDS):**

![TechShop en producción](docs/evidence/techshop-alb-production.png)

**Auto Scaling Group en dos zonas de disponibilidad, ambas instancias sanas en el ALB:**

![ASG Multi-AZ](docs/evidence/asg-multi-az-healthy.png)

**Prueba de failover:** se terminó a mano la instancia de `us-east-2a` mientras se consultaba `/health` cada 5 s. El ALB siguió respondiendo (23 de 24 peticiones con `200`, una sola sin respuesta durante ~5-10 s) y el ASG lanzó la instancia de reemplazo 2 segundos después. Detalle en [`docs/evidence/failover-test.txt`](docs/evidence/failover-test.txt).

![Actividades del ASG](docs/evidence/asg-self-healing-activities.png)

La misma prueba reveló que con `MinSize: 1` la política de target tracking reducía la capacidad a una sola zona cuando no había carga; por eso el mínimo quedó en 2.


## Stacks de CloudFormation

| Stack | Recursos principales |
|---|---|
| `network.yaml` | VPC, 4 subredes, Internet Gateway, NAT Gateway, tablas de rutas |
| `security.yaml` | 4 Security Groups (ALB, aplicación, base de datos, bastion), rol IAM con políticas de mínimo privilegio, perfil de instancia |
| `database.yaml` | RDS PostgreSQL cifrado (contraseña por referencia dinámica `ssm-secure`), DB Subnet Group, endpoint en SSM Parameter Store |
| `compute.yaml` | Application Load Balancer, Target Group, Launch Template (EBS cifrado, IMDSv2), Auto Scaling Group Multi-AZ, política de escalamiento por CPU, Bastion Host opcional |
| `monitoring.yaml` | 5 alarmas de CloudWatch, tópico SNS, grupos de logs |

## CI/CD

| Workflow | Disparador | Qué hace |
|---|---|---|
| `validate.yml` | Push y pull request a `main`/`dev` | ESLint y pruebas con Jest contra PostgreSQL 15; `cfn-lint` (falla ante errores o advertencias) y validación con la API de AWS si hay credenciales; `shellcheck` y chequeo de metadatos de autoría |
| `deploy.yml` | Manual (*Run workflow*) | Reutiliza `validate.yml`, actualiza el stack de cómputo y ejecuta un *instance refresh* del ASG; verifica el health check del ALB. Los demás stacks se crean una vez con `master-deploy.sh` |

## Stack tecnológico

| Capa | Tecnología |
|---|---|
| Infraestructura | AWS CloudFormation, VPC, EC2, ALB, RDS, CloudWatch, SNS, SSM |
| Backend | Node.js 20, Express 4, Sequelize 6, JWT, Helmet, Winston, PM2 |
| Base de datos | PostgreSQL 15 |
| Frontend | HTML5, CSS3, JavaScript, jQuery |
| Pruebas y CI/CD | Jest, Supertest, GitHub Actions |

## Despliegue

Requisitos: AWS CLI v2 con credenciales (cuenta estándar o AWS Academy Learner Lab), `jq`, `python3` y Git. Probado desde AWS CloudShell.

```bash
# 1. Correo para las alarmas de CloudWatch y, si la cuenta no admite NAT Gateway, modo sin NAT
export NOTIFICATION_EMAIL=<correo-para-alertas>
export AWS_REGION=us-east-1          # opcional
export NO_NAT=true                   # opcional: instancias en subredes públicas, SG solo acepta al ALB

# 2. Desplegar todo: genera my-dev.json (sin secretos), crea los secretos en SSM y despliega los 5 stacks
./scripts/cloudshell-bootstrap.sh

# 3. Contraseña inicial del administrador
aws ssm get-parameter --name /ecommerce/dev/app/admin-password \
  --with-decryption --query Parameter.Value --output text

# 4. Validar recursos y salud de la aplicación
ENV=dev PROJECT=ecommerce ./scripts/validate-infra.sh
./scripts/healthcheck.sh http://<ALB-DNS-NAME>

# 5. Eliminar todo al terminar (los recursos tienen costo por hora)
./scripts/destroy.sh
```

También se puede usar `./scripts/master-deploy.sh --params cloudformation/parameters/dev.json` directamente; `dev.json` refleja la configuración desplegada (sin NAT, plan gratuito) y no contiene secretos. Reemplace antes el correo de ejemplo de `NotificationEmail`.

### Secretos

`scripts/init-secrets.sh` (lo ejecuta `master-deploy.sh` antes del stack de base de datos) crea estos parámetros `SecureString` si no existen, con valores aleatorios, y nunca los imprime ni los pasa como argumento de un proceso:

| Parámetro | Uso |
|---|---|
| `/ecommerce/<env>/db/password` | Contraseña maestra de RDS (referencia dinámica en `database.yaml`) |
| `/ecommerce/<env>/app/jwt-secret` | Firma de access tokens |
| `/ecommerce/<env>/app/jwt-refresh-secret` | Firma de refresh tokens |
| `/ecommerce/<env>/app/admin-password` | Contraseña inicial del usuario admin |

Son parámetros estándar cifrados con la llave administrada `aws/ssm`: no tienen costo adicional. Al arrancar, cada instancia los lee con su rol IAM y escribe `backend/.env` con permisos `600`.

## Ejecución local

```bash
cd backend
cp .env.example .env               # ajuste DB_* y ADMIN_PASSWORD
npm ci
npm run migrate && npm run seed    # requiere PostgreSQL accesible
npm start                          # http://localhost:3000/health
npm run lint && npm test           # las pruebas usan la base ecommerce_test
```

## Pruebas y resultados

Resultados de la última ejecución local (PostgreSQL 16):

| Verificación | Resultado |
|---|---|
| `npm test` (Jest + Supertest) | 31/31 pruebas, 5 suites. Cobertura de líneas: 90% |
| Checkout: rollback ante fallo, sobreventa con compras simultáneas, doble envío del mismo usuario, carritos cruzados | Pasan con el código actual en 5 corridas seguidas; las 4 fallan con la versión anterior, que no era transaccional |
| `scripts/destroy.sh` contra un AWS CLI simulado | Omite stacks con el mismo nombre que no provienen de este repositorio, solo vacía buckets del propio stack, exige confirmar `<proyecto>-<entorno>` y se detiene ante un fallo |
| `npm run lint` (ESLint 9) | 0 problemas |
| `cfn-lint cloudformation/*.yaml` | 0 errores, 0 advertencias |
| `shellcheck -S warning scripts/*.sh` | 0 hallazgos |
| `scripts/init-secrets.sh` contra un AWS CLI simulado | Crea 4 `SecureString`, es idempotente y ningún valor aparece en argumentos ni en la salida |
| Bloque de secretos del UserData, renderizado y ejecutado contra el CLI simulado | `.env` con permisos `600`; falla si falta un secreto |
| Migraciones y seeders sobre una base vacía | OK; el seeder exige `ADMIN_PASSWORD` |

Pendiente de validar en AWS (requiere desplegar, con costo): arranque de las instancias leyendo SSM, el rol IAM acotado (Session Manager y lectura de parámetros) y RDS cifrado. Los pasos están en [`docs/deployment-guide.md`](docs/deployment-guide.md#validación-después-del-despliegue).

## Seguridad

- **Red:** solo el ALB es público (80/443). Las instancias aceptan tráfico únicamente del ALB (y del bastion, si se crea); RDS solo de las instancias.
- **Secretos:** en SSM Parameter Store (`SecureString`). RDS los recibe por referencia dinámica; las instancias los leen al arrancar. No hay secretos en el repositorio, en los templates ni en el Launch Template.
- **IAM:** el rol de las instancias no usa `AmazonSSMManagedInstanceCore` (que permite leer cualquier parámetro de la cuenta); tiene las acciones del agente SSM y lectura acotada a `/ecommerce/<env>/*`.
- **Cómputo:** IMDSv2 obligatorio y volúmenes EBS cifrados.
- **Datos:** RDS cifrado en reposo y conexión TLS desde la aplicación.
- **Aplicación:** contraseñas con bcrypt, JWT con expiración, Helmet, limitación de peticiones y validación de entradas.
- **Autoría:** `scripts/check-authorship.sh` (en CI y como hook opcional en `scripts/hooks/commit-msg`) rechaza firmas automáticas de herramientas en archivos y mensajes de commit.

## Limitaciones conocidas

- **Sin HTTPS:** el ALB escucha solo en el puerto 80. Habilitar 443 requiere un dominio y un certificado de ACM.
- **RDS en una sola zona:** la alta disponibilidad está en la capa de aplicación; Multi-AZ en RDS se dejó fuera por costo.
- **TLS a RDS sin validar el certificado** (`rejectUnauthorized: false`): el tráfico va cifrado, pero falta instalar el bundle de CA de RDS para validar el servidor.
- **AWS Academy:** el sandbox no permite crear roles IAM, así que en ese modo se usa `LabInstanceProfile` y la política de mínimo privilegio no aplica.
- **Pago simulado:** el checkout no integra una pasarela real.
- **Cifrado de RDS:** solo se define al crear la instancia. En un stack existente sin cifrar, desplegar con `StorageEncrypted=false` o migrar con una copia cifrada de un snapshot.
- **Dependencias:** `npm audit --omit=dev` reporta 7 alertas moderadas, todas indirectas: `glob`/`minimatch` dentro de `sequelize-cli` (solo se usa para migraciones, no atiende peticiones) y `uuid` dentro de Sequelize (afecta `v3/v5/v6` con buffer; la app usa `v4`). No hay corrección sin cambios incompatibles.

## Estructura

```
backend/          API REST (controladores, modelos, rutas, middleware, pruebas)
frontend/public/  Catálogo, carrito, checkout y panel de administración
cloudformation/   5 stacks + parámetros
scripts/          Despliegue, secretos (init-secrets.sh), validación, health check y destrucción
scripts/hooks/    Hook commit-msg opcional
.github/workflows Validación y despliegue
docs/             Guía de despliegue, API, troubleshooting
docs/design/      Especificación de arquitectura inicial
docs/evidence/    Capturas y registro de la prueba de failover
```

## Lecciones aprendidas

- El plan gratuito de AWS rechaza `t2.micro` y retenciones de backup de RDS mayores a 1 día; por eso son parámetros.
- RDS PostgreSQL 15+ exige SSL (`rds.force_ssl = 1`); la configuración de producción del backend lo habilita.
- Las cuentas del registro nuevo de AWS no soportan NAT Gateway: `EnableNatGateway=false` + `AppSubnetType=public` despliega las instancias en subredes públicas con un security group que solo acepta tráfico del ALB.
- Con `MinSize: 1`, el target tracking dejaba una sola zona activa; el mínimo debe ser 2 para mantener Multi-AZ.
- Pasar secretos como parámetros de CloudFormation los deja en el UserData del Launch Template, visible para cualquiera con permisos de lectura de EC2; SSM `SecureString` con referencias dinámicas lo evita.
- Un checkout sin transacción puede dejar órdenes sin descontar stock ante un fallo, y vender dos veces la última unidad ante compras simultáneas. Además, bloquear solo los productos no basta: un doble clic del mismo usuario creaba dos órdenes hasta que se bloqueó también el carrito. Las pruebas de concurrencia lo demostraron.

---

**Autor:** Jose Fernando Guerrero Mosquera · [LinkedIn](http://www.linkedin.com/in/joseguerrero2003) · [GitHub](https://github.com/joseGuerrero2003)
