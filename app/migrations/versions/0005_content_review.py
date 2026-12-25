"""Content review by two parties (/validacion → Contenido, REQ-023).

Reviewers with a personal link (name, role, hash of the link's secret) and
their answers, one row per save. No learner data; `sign_reviews` is untouched.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-25
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('content_reviewers',
    sa.Column('id', sa.String(length=32), nullable=False),
    sa.Column('language', sa.String(length=16), nullable=False),
    sa.Column('name', sa.String(length=80), nullable=False),
    sa.Column('role', sa.String(length=12), nullable=False),
    sa.Column('secret_hash', sa.String(length=64), nullable=True),
    sa.Column('expires_at', sa.DateTime(), nullable=True),
    sa.Column('revoked_at', sa.DateTime(), nullable=True),
    sa.Column('created_at', sa.DateTime(), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('content_reviewers', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_content_reviewers_language'), ['language'], unique=False)

    op.create_table('content_answers',
    sa.Column('id', sa.String(length=32), nullable=False),
    sa.Column('reviewer_id', sa.String(length=32), nullable=False),
    sa.Column('sign_id', sa.String(length=40), nullable=False),
    sa.Column('answers', sa.JSON(), nullable=False),
    sa.Column('seen', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(), nullable=False),
    sa.ForeignKeyConstraint(['reviewer_id'], ['content_reviewers.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('content_answers', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_content_answers_reviewer_id'), ['reviewer_id'], unique=False)


def downgrade() -> None:
    with op.batch_alter_table('content_answers', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_content_answers_reviewer_id'))

    op.drop_table('content_answers')
    with op.batch_alter_table('content_reviewers', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_content_reviewers_language'))

    op.drop_table('content_reviewers')
