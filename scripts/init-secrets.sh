#!/bin/bash
# init-secrets.sh - Crea (si no existen) los secretos de la aplicación en
# AWS Systems Manager Parameter Store como SecureString.
#
# - Idempotente: si un parámetro ya existe, se conserva su valor (no se rota).
# - Los valores se generan aquí y se envían a SSM por stdin (jq + file:///dev/stdin),
#   de modo que nunca aparecen en argumentos de procesos, archivos ni en la salida.
# - Se cifran con la llave administrada por AWS (alias/aws/ssm): parámetros estándar,
#   sin costo adicional.
#
# Uso:
#   PROJECT=ecommerce ENV=dev REGION=us-east-1 ./scripts/init-secrets.sh
#   ./scripts/init-secrets.sh --project ecommerce --env dev --region us-east-1
#
# Para usar un valor propio en lugar de uno generado, exporte antes de ejecutar:
#   DB_PASSWORD, JWT_SECRET, JWT_REFRESH_SECRET, ADMIN_PASSWORD
# (solo se usan cuando el parámetro todavía no existe).

set -euo pipefail

PROJECT="${PROJECT:-ecommerce}"
ENV="${ENV:-dev}"
REGION="${REGION:-${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --env)     ENV="$2"; shift 2 ;;
    --region)  REGION="$2"; shift 2 ;;
    *) echo "Opción desconocida: $1" >&2; exit 1 ;;
  esac
done

command -v jq >/dev/null 2>&1 || { echo "[ERROR] Se requiere jq" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "[ERROR] Se requiere python3" >&2; exit 1; }

PREFIX="/${PROJECT}/${ENV}"

# Genera un valor aleatorio alfanumérico. RDS no acepta '/', '"', '@' ni espacios
# en la contraseña maestra, por eso no se usan símbolos.
random_value() {
  python3 -c "import secrets,string; a=string.ascii_letters+string.digits; print(''.join(secrets.choice(a) for _ in range($1)))"
}

param_exists() {
  aws ssm get-parameter --name "$1" --region "$REGION" \
    --query 'Parameter.Name' --output text >/dev/null 2>&1
}

# put_secure <nombre> <descripción> <valor por stdin>
# El valor nunca pasa por argumentos de proceso: jq lo lee de stdin como texto crudo
# (-R) y completo (-s), y aws recibe el JSON también por stdin. Solo el nombre y la
# descripción, que no son secretos, van como argumentos.
put_secure() {
  local name="$1" description="$2"
  jq -Rs --arg n "$name" --arg d "$description" \
    '{Name:$n, Value:., Type:"SecureString", Description:$d, Tier:"Standard"}' \
    | aws ssm put-parameter --region "$REGION" --cli-input-json file:///dev/stdin \
        --query 'Version' --output text >/dev/null
}

ensure_secret() {
  local name="$1" description="$2" provided="$3" length="$4"
  if param_exists "$name"; then
    echo "[OK]    $name ya existe (se conserva el valor actual)"
    return 0
  fi
  if [ -n "$provided" ]; then
    printf '%s' "$provided" | put_secure "$name" "$description"
    echo "[OK]    $name creado con el valor proporcionado"
  else
    random_value "$length" | tr -d '\n' | put_secure "$name" "$description"
    echo "[OK]    $name creado con un valor aleatorio de $length caracteres"
  fi
}

if [ -n "${DB_PASSWORD:-}" ]; then
  if [ "${#DB_PASSWORD}" -lt 8 ] || [[ "$DB_PASSWORD" =~ [/\"@[:space:]] ]]; then
    echo "[ERROR] DB_PASSWORD debe tener al menos 8 caracteres y no puede contener / \" @ ni espacios (restricción de RDS)" >&2
    exit 1
  fi
fi
if [ -n "${JWT_SECRET:-}" ] && [ "${#JWT_SECRET}" -lt 32 ]; then
  echo "[ERROR] JWT_SECRET debe tener al menos 32 caracteres" >&2; exit 1
fi
if [ -n "${JWT_REFRESH_SECRET:-}" ] && [ "${#JWT_REFRESH_SECRET}" -lt 32 ]; then
  echo "[ERROR] JWT_REFRESH_SECRET debe tener al menos 32 caracteres" >&2; exit 1
fi

echo "Secretos en SSM Parameter Store ($REGION, prefijo $PREFIX):"
ensure_secret "$PREFIX/db/password"               "Contraseña maestra de RDS"           "${DB_PASSWORD:-}"        32
ensure_secret "$PREFIX/app/jwt-secret"            "Llave de firma de access tokens JWT" "${JWT_SECRET:-}"         64
ensure_secret "$PREFIX/app/jwt-refresh-secret"    "Llave de firma de refresh tokens"    "${JWT_REFRESH_SECRET:-}" 64
ensure_secret "$PREFIX/app/admin-password"        "Contraseña inicial del administrador" "${ADMIN_PASSWORD:-}"    20

echo ""
echo "Para consultar la contraseña inicial del administrador:"
echo "  aws ssm get-parameter --name $PREFIX/app/admin-password --with-decryption --query Parameter.Value --output text --region $REGION"
