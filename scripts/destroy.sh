#!/bin/bash
# destroy.sh - Elimina los 5 stacks del proyecto en orden inverso (USE WITH CAUTION)
#
# Salvaguardas para no tocar recursos ajenos:
#   - Solo considera stacks llamados <PROJECT>-<ENV>-<network|security|database|compute|monitoring>.
#   - Además exige que la descripción del stack sea la de la plantilla de este repositorio.
#   - Solo vacía buckets S3 que pertenezcan al propio stack de monitoreo (versiones antiguas
#     creaban uno para CloudTrail); nunca busca buckets por nombre.
#   - Muestra la lista exacta y pide escribir <PROJECT>-<ENV> para confirmar.
#   - Se detiene ante el primer borrado fallido.
# No elimina los secretos de SSM Parameter Store (/<PROJECT>/<ENV>/*); al final indica cómo hacerlo.
set -euo pipefail

ENV="${ENV:-dev}"
PROJECT="${PROJECT:-ecommerce}"
REGION="${REGION:-${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}}"

[[ "$PROJECT" =~ ^[a-z][a-z0-9-]{1,30}$ ]] || { echo "PROJECT inválido: '$PROJECT'" >&2; exit 1; }
[[ "$ENV" =~ ^[a-z][a-z0-9-]{1,15}$ ]]     || { echo "ENV inválido: '$ENV'" >&2; exit 1; }

# Descripción esperada de cada plantilla (prefijo de la propiedad Description)
declare -A EXPECTED_DESCRIPTION=(
  [monitoring]="ECommerce Monitoring Stack"
  [compute]="ECommerce Compute Stack"
  [database]="ECommerce Database Stack"
  [security]="ECommerce Security Stack"
  [network]="ECommerce Network Stack"
)
ORDER=(monitoring compute database security network)

TO_DELETE=()
for STACK in "${ORDER[@]}"; do
  FULL="${PROJECT}-${ENV}-${STACK}"
  DESC=$(aws cloudformation describe-stacks --stack-name "$FULL" --region "$REGION" \
    --query 'Stacks[0].Description' --output text 2>/dev/null || echo "__NOT_FOUND__")
  if [ "$DESC" = "__NOT_FOUND__" ]; then
    echo "  - $FULL: no existe, se omite"
  elif [[ "$DESC" == "${EXPECTED_DESCRIPTION[$STACK]}"* ]]; then
    TO_DELETE+=("$FULL")
  else
    echo "  - $FULL: existe pero NO proviene de este repositorio (descripción: '$DESC'). Se omite." >&2
  fi
done

if [ "${#TO_DELETE[@]}" -eq 0 ]; then
  echo "No hay stacks de $PROJECT-$ENV para eliminar en $REGION."
  exit 0
fi

echo ""
echo "WARNING: se eliminarán estos stacks en $REGION (incluida la base de datos RDS y sus datos):"
printf '  * %s\n' "${TO_DELETE[@]}"
echo ""
read -r -p "Escriba '$PROJECT-$ENV' para confirmar: " CONFIRM
[ "$CONFIRM" != "$PROJECT-$ENV" ] && echo "Cancelado." && exit 0

# Vacía solo los buckets S3 que son recursos del propio stack (legado de CloudTrail)
empty_stack_buckets() {
  local stack="$1" bucket
  for bucket in $(aws cloudformation describe-stack-resources --stack-name "$stack" --region "$REGION" \
      --query "StackResources[?ResourceType=='AWS::S3::Bucket'].PhysicalResourceId" --output text); do
    echo "Vaciando bucket del stack $stack: $bucket"
    aws s3 rm "s3://$bucket" --recursive --region "$REGION"
  done
}

for FULL in "${TO_DELETE[@]}"; do
  [[ "$FULL" == *-monitoring ]] && empty_stack_buckets "$FULL"
  echo "Eliminando: $FULL"
  aws cloudformation delete-stack --stack-name "$FULL" --region "$REGION"
  if ! aws cloudformation wait stack-delete-complete --stack-name "$FULL" --region "$REGION"; then
    STATUS=$(aws cloudformation describe-stacks --stack-name "$FULL" --region "$REGION" \
      --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo "DESCONOCIDO")
    echo "ERROR: no se pudo eliminar $FULL (estado: $STATUS). Se detiene sin borrar los stacks restantes." >&2
    exit 1
  fi
  echo "Eliminado: $FULL"
done

echo ""
echo "Stacks de $PROJECT-$ENV eliminados."
echo "Los secretos de SSM se conservan (sin costo). Para borrarlos también:"
echo "  aws ssm get-parameters-by-path --path /$PROJECT/$ENV --recursive --region $REGION --query 'Parameters[].Name' --output text"
echo "  aws ssm delete-parameters --names <nombres> --region $REGION"
