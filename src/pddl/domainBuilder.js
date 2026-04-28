// Deliveroo PDDL domain builder. Kept in code so the planner wrapper can use
// the same domain string without reading files at runtime.
/**
 * Return the static Deliveroo PDDL domain.
 *
 * Inputs: none.
 * Output: PDDL domain string containing move, pickup, and putdown actions.
 */
export const buildDeliverooDomain = () => {
  return DELIVEROO_DOMAIN;
};

export const DELIVEROO_DOMAIN = `(define (domain deliveroo)
  (:requirements :strips :typing)
  (:types agent parcel tile)
  (:predicates
    (at ?a - agent ?t - tile)
    (parcel-at ?p - parcel ?t - tile)
    (carrying ?a - agent ?p - parcel)
    (delivered ?p - parcel)
    (delivery ?t - tile)
    (adjacent ?from - tile ?to - tile)
    (walkable ?t - tile)
    (free ?t - tile)
  )
  (:action move
    :parameters (?a - agent ?from - tile ?to - tile)
    :precondition (and (at ?a ?from) (adjacent ?from ?to) (walkable ?to) (free ?to))
    :effect (and (not (at ?a ?from)) (at ?a ?to) (free ?from) (not (free ?to)))
  )
  (:action pickup
    :parameters (?a - agent ?p - parcel ?t - tile)
    :precondition (and (at ?a ?t) (parcel-at ?p ?t))
    :effect (and (carrying ?a ?p) (not (parcel-at ?p ?t)))
  )
  (:action putdown
    :parameters (?a - agent ?p - parcel ?t - tile)
    :precondition (and (at ?a ?t) (carrying ?a ?p) (delivery ?t))
    :effect (and (delivered ?p) (not (carrying ?a ?p)))
  )
)`;
